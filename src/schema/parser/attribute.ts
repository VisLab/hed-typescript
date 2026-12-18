import { getElementDescription, getElementName, type HedSchemaXMLCollection, type HedSchemaXMLObject } from '../xmlType'
import { getDefinitionElements, SchemaEntryParser } from './schemaEntry'
import type SchemaEntryManager from '../entries/schemaEntryManager'
import type SchemaProperty from '../entries/property'
import SchemaAttribute from '../entries/attribute'
import { ATTRIBUTE_NAMES } from '../knownNames'

import { IssueError } from '../../issues/issues'

export default class AttributeParser extends SchemaEntryParser<SchemaAttribute> {
  /**
   * The schema properties.
   */
  private readonly properties: SchemaEntryManager<SchemaProperty>

  /**
   * The lower-cased names of the standard schema's attributes: those declared without inLibrary by a standard or
   * merged file.
   */
  private readonly standardNames = new Set<string>()

  /**
   * Schema attribute names are case-insensitive (HED specification 3.1.5).
   */
  protected override get caseInsensitiveNames(): boolean {
    return true
  }

  protected override get codeSpellings(): readonly string[] {
    return ATTRIBUTE_NAMES
  }

  /**
   * Constructor.
   *
   * @param xmlCollection - A collection of XML data for a given prefix.
   * @param properties - The parsed mapping of schema properties.
   */
  public constructor(xmlCollection: HedSchemaXMLCollection, properties: SchemaEntryManager<SchemaProperty>) {
    super(xmlCollection)
    this.properties = properties
  }

  /**
   * Parse attributes in a specific schema.
   *
   * @param schemaXml - The XML for a specific schema.
   */
  protected override _parseSchema(schemaXml: HedSchemaXMLObject): void {
    const unmerged = schemaXml.HED.$.unmerged === true
    const namesHere = new Set<string>()
    for (const definition of getDefinitionElements(schemaXml.HED, 'schemaAttribute')) {
      const attributeName = getElementName(definition)
      // A name listed twice in one schema is a compliance error of that schema, which loads anyway (specification
      // 3.1.2.4); the first declaration is kept. Schema attribute names are case-insensitive (specification 3.1.5).
      if (namesHere.has(attributeName.toLowerCase())) {
        continue
      }
      namesHere.add(attributeName.toLowerCase())
      if (unmerged && this.standardNames.has(attributeName.toLowerCase())) {
        // An unmerged partnered library MUST NOT use a name of its standard partner (specification 7.4.1); such a
        // library cannot be loaded (specification 3.1.2.4).
        IssueError.generateAndThrow('lazyPartneredSchemaOverloadsStandardEntry', { entryName: attributeName })
      }
      if (
        !unmerged &&
        !(definition.property ?? []).some((element) => getElementName(element).toLowerCase() === 'inlibrary')
      ) {
        if (this.standardNames.has(attributeName.toLowerCase())) {
          // Another copy of an attribute of the standard schema partner, in a merged library file: the first is kept
          // and they are not compared, since loading does not check that the copy is unchanged.
          continue
        }
        this.standardNames.add(attributeName.toLowerCase())
      }
      const attributeDescription = getElementDescription(definition)
      const propertyElements = definition.property ?? []
      const properties = propertyElements
        .map((element) => this.properties.getEntry(getElementName(element)))
        .filter((property) => property !== undefined)
      const isRecursive = this._determineAttributeRecursion(properties)
      const entryName = this._preferredName(attributeName)
      this.addEntry(entryName, new SchemaAttribute(entryName, attributeDescription, new Set(properties), isRecursive))
    }
  }

  protected override _definitionNames(schemaXml: HedSchemaXMLObject): string[] {
    return getDefinitionElements(schemaXml.HED, 'schemaAttribute').map(getElementName)
  }

  /**
   * Determine whether a given list of properties infers that an attribute is recursive.
   *
   * @param properties - A list of properties held by an attribute being parsed.
   * @returns Whether the attribute is recursive.
   */
  private _determineAttributeRecursion(properties: SchemaProperty[]): boolean {
    const annotationProperty = this.properties.getEntry('annotationProperty')
    if (annotationProperty) {
      return !properties.includes(annotationProperty)
    }
    const isInheritedProperty = this.properties.getEntry('isInheritedProperty')
    if (isInheritedProperty) {
      return properties.includes(isInheritedProperty)
    }
    // The case of extensionAllowed will be handled by the SchemaAttribute constructor.
    return false
  }
}
