/**
 * This module checks the rows of the extra sections (Sources, Prefixes and External annotations) of a merge group.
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
 * Check that two library schemas of a merge group do not give a row of an extra section different contents.
 *
 * A row is identified by its key; rows with the same key and the same contents are kept once, and the inLibrary mark
 * is not compared. Rows with the same key and other contents fail the load (HED specification 3.1.2.4, Appendix B
 * SCHEMA_LOAD_FAILED e). Only the rows a library contributes are compared: every row of an unmerged file, and the
 * rows with the inLibrary attribute of a merged file. A partner's rows are not compared. A key repeated within one
 * schema is a compliance error of that schema, which loads anyway (HED specification 3.1.2.4); only its first row
 * is compared with the other schemas.
 *
 * @param schemaXmls - The XML data of the schemas of the merge group.
 * @throws {@link IssueError} If two libraries have a row with the same key and different contents.
 */
export default function checkExtraRowConflicts(schemaXmls: Iterable<HedSchemaXMLObject>): void {
  const seen = new Map<string, Map<string, { library: string; fields: Map<string, string> }>>(
    extraSections.map(({ name }) => [name, new Map()]),
  )
  for (const schemaXml of schemaXmls) {
    const library = schemaXml.HED.$?.library
    if (library === undefined) {
      continue
    }
    const unmerged = schemaXml.HED.$?.unmerged === true
    for (const { section, row: rowName, name, keyFields } of extraSections) {
      const sectionElement = schemaXml.HED[section] as Record<string, ExtraRowElement[] | undefined> | undefined
      const rows = sectionElement?.[rowName] ?? []
      const earlierRows = seen.get(name)!
      const keysHere = new Set<string>()
      for (const row of rows) {
        if (!unmerged && !hasInLibrary(row)) {
          continue
        }
        const fields = rowFields(row)
        const keyValues = keyFields.map((field) => fields.get(field) ?? '')
        const key = JSON.stringify(keyValues)
        if (keysHere.has(key)) {
          continue
        }
        keysHere.add(key)
        const earlier = earlierRows.get(key)
        if (earlier === undefined) {
          earlierRows.set(key, { library, fields })
          continue
        }
        const allFields = new Set([...fields.keys(), ...earlier.fields.keys()])
        const differences = [...allFields].filter(
          (field) => (fields.get(field) ?? '') !== (earlier.fields.get(field) ?? ''),
        )
        if (differences.length > 0) {
          IssueError.generateAndThrow('lazyPartneredSchemasConflictingRow', {
            section: name,
            key: keyValues.join(' '),
            library,
            otherLibrary: earlier.library,
            fields: differences.toSorted().join(', '),
          })
        }
      }
    }
  }
}
