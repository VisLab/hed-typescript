/**
 * This module checks the rows of the extra sections (Sources, Prefixes and External annotations) of a namespace group.
 * @module schema/extraRows
 */

import { IssueError } from '../issues/issues'
import { type ExtraRowElement, type HedSchemaXMLObject } from './xmlType'

type ExtraSection = {
  section: 'schemaSources' | 'schemaPrefixes' | 'externalAnnotations'
  row: 'schemaSource' | 'schemaPrefix' | 'externalAnnotation'
  name: string
  keyFields: string[]
}

/**
 * The extra sections: the section element, the row element, the section name in the specification, and the fields
 * that make up the key of a row (HED specification 3.1.2.2).
 */
const extraSections: ExtraSection[] = [
  { section: 'schemaSources', row: 'schemaSource', name: 'Sources', keyFields: ['name'] },
  { section: 'schemaPrefixes', row: 'schemaPrefix', name: 'Prefixes', keyFields: ['name'] },
  {
    section: 'externalAnnotations',
    row: 'externalAnnotation',
    name: 'External annotations',
    keyFields: ['name', 'id'],
  },
]

/**
 * Extract the fields of a row of an extra section, without its attributes (the inLibrary mark).
 *
 * @param row - The XML element of the row.
 * @returns The text of each field of the row.
 */
function rowFields(row: ExtraRowElement): Map<string, string> {
  const fields = new Map<string, string>()
  for (const [field, value] of Object.entries(row)) {
    if (field === 'attribute' || field === '$' || field === '_') {
      continue
    }
    const text = (value as { _?: string | number } | undefined)?._
    fields.set(field, text === undefined ? '' : String(text))
  }
  return fields
}

/**
 * Whether a row of an extra section carries the inLibrary attribute.
 *
 * @param row - The XML element of the row.
 * @returns Whether the row has the inLibrary attribute. Schema attribute names are case-insensitive (HED specification
 *     3.1.5).
 */
function hasInLibrary(row: ExtraRowElement): boolean {
  return (row.attribute ?? []).some((attribute) => String(attribute.name?._ ?? '').toLowerCase() === 'inlibrary')
}

/**
 * The rows of one section of a schema.
 *
 * @param schemaXml - The XML data of a schema.
 * @param section - The extra section.
 * @returns The XML elements of its rows.
 */
function sectionRows(schemaXml: HedSchemaXMLObject, { section, row }: ExtraSection): ExtraRowElement[] {
  const sectionElement = schemaXml.HED[section] as Record<string, ExtraRowElement[] | undefined> | undefined
  return sectionElement?.[row] ?? []
}

/**
 * The comparison key of a row: its key fields, compared without regard to case.
 *
 * @param fields - The fields of the row.
 * @param keyFields - The fields that make up the key of a row of its section.
 * @returns The comparison key.
 */
function rowKey(fields: Map<string, string>, keyFields: string[]): string {
  return JSON.stringify(keyFields.map((field) => (fields.get(field) ?? '').toLowerCase()))
}

/**
 * The fields in which two rows with the same key differ. Key fields are compared without regard to case.
 *
 * @param fields - The fields of one row.
 * @param otherFields - The fields of the other row.
 * @param keyFields - The fields that make up the key of a row of their section.
 * @returns The names of the differing fields, sorted.
 */
function differentFields(fields: Map<string, string>, otherFields: Map<string, string>, keyFields: string[]): string[] {
  const fold = (field: string, value: string): string => (keyFields.includes(field) ? value.toLowerCase() : value)
  const allFields = new Set([...fields.keys(), ...otherFields.keys()])
  return [...allFields]
    .filter((field) => fold(field, fields.get(field) ?? '') !== fold(field, otherFields.get(field) ?? ''))
    .toSorted()
}

/**
 * Collect the rows of the standard schema partner of a namespace group, by section and comparison key.
 *
 * The partner's rows are those of the base of the group: the rows without the inLibrary attribute of the first
 * merged library file, which holds a copy of its partner, else those of the listed or loaded standard schema. A
 * listed standard schema is not among the schemas when a merged library file is the base.
 *
 * @param schemaXmls - The XML data of the schemas of the namespace group.
 * @returns The fields of the partner's rows, by section name and key.
 */
function partnerRows(schemaXmls: Iterable<HedSchemaXMLObject>): Map<string, Map<string, Map<string, string>>> {
  const schemas = [...schemaXmls]
  const partner =
    schemas.find((schemaXml) => schemaXml.HED.$?.library === undefined) ??
    schemas.find((schemaXml) => schemaXml.HED.$?.unmerged !== true && schemaXml.HED.$?.withStandard !== undefined)
  const rows = new Map<string, Map<string, Map<string, string>>>(
    extraSections.map(({ name }) => [name, new Map<string, Map<string, string>>()]),
  )
  if (partner === undefined) {
    return rows
  }
  const isStandard = partner.HED.$?.library === undefined
  for (const extraSection of extraSections) {
    const sectionRowsByKey = rows.get(extraSection.name)!
    for (const row of sectionRows(partner, extraSection)) {
      if (isStandard || !hasInLibrary(row)) {
        const fields = rowFields(row)
        const key = rowKey(fields, extraSection.keyFields)
        if (!sectionRowsByKey.has(key)) {
          sectionRowsByKey.set(key, fields)
        }
      }
    }
  }
  return rows
}

/**
 * A row seen earlier: where it came from and its fields.
 */
type SeenRow = { source: string; fields: Map<string, string> }

/**
 * Check that rows of an extra section with the same key have the same contents.
 *
 * A row is identified by its key, compared without regard to case. Rows with the same key must have the same
 * contents, in two library schemas of a namespace group and in a library schema and its standard schema partner, also
 * when the library is loaded alone; other contents fail the load (SCHEMA_LOAD_FAILED). Rows with the same contents
 * are kept once, as the partner's row when the key is the partner's. The inLibrary mark is not compared, and neither
 * is the case of a key. The rows a library contributes are every row of an unmerged file and the rows with the
 * inLibrary attribute of a merged file. A key a library repeats within its own file is a compliance error of that
 * file, which loads anyway: each of its rows is compared with the partner and the other libraries, never with each
 * other.
 *
 * @param schemaXmls - The XML data of the schemas of the namespace group.
 * @throws {IssueError} If two rows with the same key have different contents.
 */
export default function checkExtraRowConflicts(schemaXmls: Iterable<HedSchemaXMLObject>): void {
  // Both passes read the schemas, so a single-use iterable is read into an array once.
  const schemas = [...schemaXmls]
  const partner = partnerRows(schemas)
  // Section name -> key -> the partner's row, then the rows of earlier libraries.
  const seen = new Map<string, Map<string, SeenRow[]>>(
    extraSections.map(({ name }) => [
      name,
      new Map<string, SeenRow[]>(
        [...partner.get(name)!].map(([key, fields]) => [key, [{ source: 'the standard schema partner', fields }]]),
      ),
    ]),
  )
  for (const schemaXml of schemas) {
    const library = schemaXml.HED.$?.library
    if (library === undefined) {
      continue
    }
    const unmerged = schemaXml.HED.$?.unmerged === true
    for (const extraSection of extraSections) {
      const { name, keyFields } = extraSection
      const earlierRows = seen.get(name)!
      const own: [string, Map<string, string>][] = []
      for (const row of sectionRows(schemaXml, extraSection)) {
        if (!unmerged && !hasInLibrary(row)) {
          continue
        }
        const fields = rowFields(row)
        const key = rowKey(fields, keyFields)
        for (const earlier of earlierRows.get(key) ?? []) {
          const differences = differentFields(fields, earlier.fields, keyFields)
          if (differences.length > 0) {
            IssueError.generateAndThrow('lazyPartneredSchemasConflictingRow', {
              section: name,
              key: keyFields.map((field) => fields.get(field) ?? '').join(' '),
              library,
              other: earlier.source,
              fields: differences.join(', '),
            })
          }
        }
        own.push([key, fields])
      }
      for (const [key, fields] of own) {
        earlierRows.set(key, [...(earlierRows.get(key) ?? []), { source: `library "${library}"`, fields }])
      }
    }
  }
}
