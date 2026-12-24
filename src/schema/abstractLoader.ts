/**
 * This module holds the abstract superclass for a schema loader.
 * @module schema/abstractLoader
 */

import partition from 'lodash/partition'
import zip from 'lodash/zip'

import { HedSchema, HedSchemas } from './containers'
import checkExtraRowConflicts from './extraRows'
import SchemaParser from './parser/schemaParser'
import { SchemaSpec, SchemasSpec } from './specs'
import { HedSchemaXMLCollection, type HedSchemaXMLObject } from './xmlType'
import { IssueError, type IssueParameters } from '../issues/issues'
import { splitStringAndTrim } from '../utils/string'
import parseSchemaXML from '../utils/xml'

/**
 * Read a remote file using HTTPS.
 *
 * @param url - The remote URL.
 * @returns A promise with the file contents.
 * @throws {IssueError} If the network read failed.
 */
async function readHTTPSFile(url: string): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) {
    IssueError.generateAndThrow('networkReadError', {
      url: url,
      statusCode: response.status.toString(),
      statusText: response.statusText,
    })
  }
  return response.text()
}

export default abstract class AbstractHedSchemaLoader {
  /**
   * Build a schema collection object from a schema specification.
   *
   * @param schemaSpecs - The description of which schemas to use.
   * @returns The schema container object and any issues found.
   * @throws {IssueError} If the schema specification is invalid or schemas cannot be built.
   */
  public async buildSchemas(schemaSpecs: SchemasSpec): Promise<HedSchemas> {
    const schemaPrefixes = Array.from(schemaSpecs.data.keys())
    /* Data format example:
     * [[xmlData, ...], [xmlData, xmlData, ...], ...] */
    const schemaXmlData = await Promise.all(
      schemaPrefixes.map((prefix) => {
        const specs = schemaSpecs.data.get(prefix) ?? []
        return Promise.all(specs.map((spec) => this.loadSchema(spec)))
      }),
    )
    const schemaObjects = await Promise.all(
      schemaXmlData.map((schemaXmls, index) => this.buildSchemaObjects(schemaPrefixes[index], schemaXmls)),
    )
    const schemas = new Map<string, HedSchema>(zip(schemaPrefixes, schemaObjects) as [string, HedSchema][])
    return new HedSchemas(schemas)
  }

  /**
   * Build HED schemas from a version specification string.
   *
   * @param hedVersionString - The HED version specification string (can contain comma-separated versions;
   *   spaces around an entry are ignored, and an empty entry is refused).
   * @returns A Promise that resolves to the built schemas.
   * @throws {IssueError} If the schema specification is invalid or schemas cannot be built.
   */
  public async buildSchemasFromVersion(hedVersionString?: string): Promise<HedSchemas> {
    hedVersionString ??= ''
    const hedVersionSpecStrings = hedVersionString.trim() === '' ? [] : splitStringAndTrim(hedVersionString, ',')
    if (hedVersionSpecStrings.includes('')) {
      IssueError.generateAndThrow('invalidSchemaSpecification', { spec: hedVersionString })
    }
    const hedVersionSpecs = SchemasSpec.parseVersionSpecs(hedVersionSpecStrings)
    return this.buildSchemas(hedVersionSpecs)
  }

  /**
   * Build a single merged schema container object from one or more XML files.
   *
   * @remarks
   * A schema name listed twice in the group is rejected earlier, when the version specification is parsed
   * ({@link SchemasSpec.addSchemaSpec}), except for schemas given by local path, whose names are checked here.
   *
   * @param prefix - The prefix whose schema object is being created.
   * @param xmlData - The schemas' XML data.
   * @returns The HED schema object.
   * @throws {IssueError} If the group breaks a namespace group rule or two of its schemas conflict.
   */
  private async buildSchemaObjects(prefix: string, xmlData: HedSchemaXMLObject[]): Promise<HedSchema> {
    const names = xmlData.map((xml) => (xml.HED.$.library ?? '').toLowerCase())
    const repeatedName = names.find((name, index) => names.indexOf(name) !== index)
    if (repeatedName !== undefined) {
      const schema = repeatedName ? `library "${repeatedName}"` : 'the standard schema'
      IssueError.generateAndThrow('multipleVersionsOfSameLibrarySchema', { schema, prefix })
    }

    const [standardSchemas, librarySchemas] = partition(xmlData, (xml) => xml.HED.$.library === undefined)
    const [partneredLibrarySchemas, nonPartneredLibrarySchemas] = partition(
      librarySchemas,
      (xml) => xml.HED.$.withStandard !== undefined,
    )
    const [mergedLibrarySchemas, unmergedLibrarySchemas] = partition(
      partneredLibrarySchemas,
      (xml) => xml.HED.$.unmerged !== true,
    )

    const isNonPartneredSchema = nonPartneredLibrarySchemas.length > 0
    if (isNonPartneredSchema) {
      if (xmlData.length > 1) {
        IssueError.generateAndThrow('nonPartneredSchemaWithAnotherSchema', { prefix })
      }
      const schemaEntries = new SchemaParser(new HedSchemaXMLCollection(xmlData[0])).parse()
      return new HedSchema(xmlData[0], schemaEntries, prefix)
    }

    const standardVersions = new Set([
      ...standardSchemas.map((xml) => xml.HED.$.version),
      ...partneredLibrarySchemas.map((xml) => xml.HED.$.withStandard),
    ] as string[])
    if (standardVersions.size !== 1) {
      IssueError.generateAndThrow('differentWithStandard', {
        versions: JSON.stringify(Array.from(standardVersions).toSorted((a, b) => a.localeCompare(b))),
      })
    }
    const standardVersion = Array.from(standardVersions)[0]

    const standardSchema = standardSchemas?.[0]

    // The base is the first merged library file, wherever it and the standard schema are listed: a merged file
    // contains its own copy of the partner, which is used even when the standard schema is listed too. Without a
    // merged file, the base is the listed standard schema, else the partner loaded below.
    let baseSchemaXml = mergedLibrarySchemas.shift() ?? standardSchema
    // The schemas in the order of the version specification, which decides the spelling of a name written with
    // different capitalization; a partner the loader adds comes first.
    let listedSchemaXmls = xmlData
    // The standard tags take the spelling of the standard partner's own file, not that of a
    // merged library file's copy of it.
    let standardSpellingXml: HedSchemaXMLObject | undefined = standardSchema

    if (baseSchemaXml === undefined) {
      baseSchemaXml = await this.loadSchema(new SchemaSpec(prefix, standardVersion))
      listedSchemaXmls = [baseSchemaXml, ...xmlData]
      standardSpellingXml = baseSchemaXml
    } else if (standardSpellingXml === undefined) {
      standardSpellingXml = await this.loadBundledPartner(new SchemaSpec(prefix, standardVersion))
    }
    const schemaXmls = new HedSchemaXMLCollection(
      baseSchemaXml,
      standardVersion,
      mergedLibrarySchemas,
      unmergedLibrarySchemas,
      listedSchemaXmls,
      standardSpellingXml,
    )

    checkExtraRowConflicts(schemaXmls)
    const schemaEntries = new SchemaParser(schemaXmls).parse()
    // The group is named after the listed standard schema, else its first library, merged or unmerged: an unmerged
    // library is parsed into its loaded partner but keeps its own name and version, as its merged file would.
    const identitySchemaXml = standardSchema ?? librarySchemas[0]
    return new HedSchema(identitySchemaXml, schemaEntries, prefix)
  }

  /**
   * Load schema XML data from a schema version or path description.
   *
   * @param schemaDef - The description of which schema to use.
   * @returns The schema XML data.
   * @throws {IssueError} If the schema could not be loaded.
   * @internal
   */
  public async loadSchema(schemaDef: SchemaSpec | null): Promise<HedSchemaXMLObject> {
    const xmlData = await this.loadPromise(schemaDef)
    if (xmlData === null) {
      IssueError.generateAndThrow('invalidSchemaSpecification', { spec: JSON.stringify(schemaDef) })
    }
    return xmlData
  }

  /**
   * Choose the schema Promise from a schema version or path description.
   *
   * @param schemaDef - The description of which schema to use.
   * @returns The schema XML data, or null if there is no description.
   * @throws {IssueError} If the schema could not be loaded.
   */
  private async loadPromise(schemaDef: SchemaSpec | null): Promise<HedSchemaXMLObject | null> {
    if (schemaDef === null) {
      return null
    } else if (schemaDef.localPath) {
      return this.loadLocalSchema(schemaDef.localPath)
    } else if (this.hasBundledSchema(schemaDef)) {
      return this.loadBundledSchema(schemaDef)
    } else {
      return this.loadRemoteSchema(schemaDef)
    }
  }

  /**
   * Load the XML data of a standard schema partner if this validator bundles it; never fetches it.
   *
   * @param schemaDef - The standard schema version.
   * @returns The schema XML data, or undefined if it is not bundled or cannot be read.
   */
  private async loadBundledPartner(schemaDef: SchemaSpec): Promise<HedSchemaXMLObject | undefined> {
    if (!this.hasBundledSchema(schemaDef)) {
      return undefined
    }
    try {
      return await this.loadBundledSchema(schemaDef)
    } catch {
      return undefined
    }
  }

  /**
   * Load schema XML data from a bundled file.
   *
   * @param schemaDef - The description of which schema to use.
   * @returns The schema XML data.
   * @throws {IssueError} If the schema could not be loaded.
   */
  private async loadBundledSchema(schemaDef: SchemaSpec): Promise<HedSchemaXMLObject> {
    try {
      const bundledSchemaData = await this.getBundledSchema(schemaDef)
      return parseSchemaXML(bundledSchemaData)
    } catch (error) {
      IssueError.generateAndRethrow(
        error,
        (error) => ['bundledSchemaLoadFailed', { spec: JSON.stringify(schemaDef), error: error.message }],
        'Illegal error type when loading bundled schema',
      )
    }
  }

  /**
   * Determine whether this validator bundles a particular schema.
   *
   * @param schemaDef - The description of which schema to use.
   * @returns Whether this validator bundles a particular schema.
   * @throws {IssueError} If the schema could not be loaded.
   */
  protected abstract hasBundledSchema(schemaDef: SchemaSpec): boolean

  /**
   * Retrieve the contents of a bundled schema.
   *
   * @param schemaDef - The description of which schema to use.
   * @returns The raw schema XML data.
   * @throws {IssueError} If the schema could not be loaded.
   */
  protected abstract getBundledSchema(schemaDef: SchemaSpec): Promise<string>

  /**
   * Load schema XML data from the HED GitHub repository.
   *
   * @param schemaDef - The standard schema version to load.
   * @returns The schema XML data.
   * @throws {IssueError} If the schema could not be loaded.
   */
  private async loadRemoteSchema(schemaDef: SchemaSpec): Promise<HedSchemaXMLObject> {
    let url: string
    if (schemaDef.library) {
      const library = schemaDef.library.toLowerCase()
      url = `https://raw.githubusercontent.com/hed-standard/hed-schemas/refs/heads/main/library_schemas/${library}/hedxml/HED_${library}_${schemaDef.version}.xml`
    } else {
      url = `https://raw.githubusercontent.com/hed-standard/hed-schemas/refs/heads/main/standard_schema/hedxml/HED${schemaDef.version}.xml`
    }
    return this.loadSchemaFile(readHTTPSFile(url), 'remoteSchemaLoadFailed', { spec: JSON.stringify(schemaDef) })
  }

  /**
   * Load schema XML data from a local file.
   *
   * @param path - The path to the schema XML data.
   * @returns The schema XML data.
   * @throws {IssueError} If the schema could not be loaded.
   */
  protected abstract loadLocalSchema(path: string): Promise<HedSchemaXMLObject>

  /**
   * Actually load the schema XML file.
   *
   * @param xmlDataPromise - The Promise containing the unparsed XML data.
   * @param issueCode - The issue code.
   * @param issueArgs - The issue arguments passed from the calling function.
   * @returns The parsed schema XML data.
   * @throws {IssueError} If the schema could not be loaded.
   */
  protected async loadSchemaFile(
    xmlDataPromise: Promise<string>,
    issueCode: string,
    issueArgs: IssueParameters,
  ): Promise<HedSchemaXMLObject> {
    try {
      const data = await xmlDataPromise
      return parseSchemaXML(data)
    } catch (error) {
      IssueError.generateAndRethrow(
        error,
        (error) => [issueCode, { ...issueArgs, error: error.message }],
        'Illegal error type when loading schema file',
      )
    }
  }
}
