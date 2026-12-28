/**
 * XML parsing utilities.
 * @module
 */

import { XMLParser, XMLValidator } from 'fast-xml-parser'

import {
  type HedSchemaXMLObject,
  type HedSchemaRootElement,
  type NamedElement,
  type NodeElement,
} from '../schema/xmlType'
import { IssueError } from '../issues/issues'
import { isSemanticVersion } from './version'

/**
 * The section elements every schema file has, empty or not. The prologue, epilogue,
 * sources, prefixes and external annotations may be missing.
 */
const requiredSections = [
  'schema',
  'unitClassDefinitions',
  'unitModifierDefinitions',
  'valueClassDefinitions',
  'schemaAttributeDefinitions',
  'propertyDefinitions',
] as const

/**
 * The elements that must have a name: the schema elements and their definitions, the schema attributes, and the
 * properties of schema attributes.
 */
const namedElements = new Set([
  'node',
  'attribute',
  'property',
  'unit',
  'propertyDefinition',
  'schemaAttributeDefinition',
  'valueClassDefinition',
  'unitModifierDefinition',
  'unitClassDefinition',
])

/**
 * Parse the schema XML data.
 *
 * @param data - The XML data.
 * @returns The schema XML data.
 * @throws {IssueError} If the data is not well-formed XML, lacks a required section, has a schema element or attribute
 *     with no name, or its header has no valid version or an invalid withStandard.
 */
export default function parseSchemaXML(data: string): HedSchemaXMLObject {
  const validation = XMLValidator.validate(data)
  if (validation !== true) {
    IssueError.generateAndThrow('schemaXmlNotWellFormed', {
      error: validation.err.msg,
      line: String(validation.err.line),
    })
  }
  const alwaysArray = new Set([
    'node',
    'property',
    'attribute',
    'value',
    'unit',
    'propertyDefinition',
    'schemaAttributeDefinition',
    'valueClassDefinition',
    'unitModifierDefinition',
    'unitClassDefinition',
    'schemaSource',
    'schemaPrefix',
    'externalAnnotation',
  ])
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    alwaysCreateTextNode: true,
    textNodeName: '_',
    ignoreDeclaration: true,
    ignorePiTags: true,
    attributesGroupName: '$',
    // Header flags such as unmerged are written "True" by the schema tools; accept any case.
    attributeValueProcessor: (_, attrValue) => {
      if (attrValue.toLowerCase() === 'true') {
        return true
      }
      if (attrValue.toLowerCase() === 'false') {
        return false
      }
      return attrValue
    },
    isArray: (name) => {
      if (alwaysArray.has(name)) {
        // console.log(`Making ${name} an array`)
        return true
      }
      return false
    },
  })

  const xmlData = parser.parse(data) as HedSchemaXMLObject
  checkSections(xmlData)
  checkHeaderVersions(data)
  checkElementNames(xmlData.HED, 'the "HED" element')
  setParent(xmlData.HED)
  return xmlData
}

/**
 * Check that the root element is HED and has every required section.
 *
 * @param xmlData - The parsed XML data.
 * @throws {IssueError} If the HED element or a required section is missing.
 */
function checkSections(xmlData: HedSchemaXMLObject): void {
  const root: unknown = xmlData?.HED
  if (root === undefined) {
    IssueError.generateAndThrow('missingSchemaSection', { section: 'HED' })
  }
  for (const section of requiredSections) {
    if (typeof root !== 'object' || root === null || !(section in root)) {
      IssueError.generateAndThrow('missingSchemaSection', { section })
    }
  }
}

/**
 * Read the attributes of the schema file header exactly as written.
 *
 * The parser that reads the schema trims every attribute value, which would hide spaces in a version.
 *
 * @param data - The XML data, known to be well-formed.
 * @returns The header attributes, by name.
 */
function readHeaderAttributes(data: string): Record<string, string | undefined> {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    attributesGroupName: '$',
    trimValues: false,
    // The sections are not needed, so they are not parsed.
    stopNodes: ['HED.*'],
  })
  const xmlData = parser.parse(data) as { HED: { $?: Record<string, string | undefined> } }
  return xmlData.HED.$ ?? {}
}

/**
 * Check that the header of the schema file has a version, and that it and any withStandard are semantic versions.
 *
 * @param data - The XML data, whose HED element is known to exist.
 * @throws {IssueError} If the header has no version, or its version or withStandard is not a semantic version.
 */
function checkHeaderVersions(data: string): void {
  const { version, withStandard } = readHeaderAttributes(data)
  if (version === undefined) {
    IssueError.generateAndThrow('missingSchemaHeaderVersion')
  }
  if (!isSemanticVersion(version)) {
    IssueError.generateAndThrow('invalidSchemaHeaderVersion', { version })
  }
  if (withStandard !== undefined && !isSemanticVersion(withStandard)) {
    IssueError.generateAndThrow('invalidSchemaHeaderWithStandard', { withStandard })
  }
}

/**
 * Check that every element that must have a name has one that is not blank.
 *
 * This runs before the parents of the nodes are set, so the data is still a tree.
 *
 * @param element - The parsed XML of an element.
 * @param container - A description of the element for the message.
 * @throws {IssueError} If a named element inside this one has an empty name or no name.
 */
function checkElementNames(element: unknown, container: string): void {
  if (typeof element !== 'object' || element === null) {
    return
  }
  for (const [childName, childValue] of Object.entries(element)) {
    const children: unknown[] = Array.isArray(childValue) ? childValue : [childValue]
    for (const child of children) {
      let description = `the "${childName}" element`
      if (namedElements.has(childName)) {
        const name = String((child as Partial<NamedElement>).name?._ ?? '').trim()
        if (name === '') {
          IssueError.generateAndThrow('missingSchemaElementName', { element: childName, container })
        }
        description += ` "${name}"`
      }
      checkElementNames(child, description)
    }
  }
}

/**
 * Handle top level of parent-setting recursion before passing to setNodeParent.
 *
 * @param rootElement - The root element of the XML tree.
 */
function setParent(rootElement: HedSchemaRootElement): void {
  const childNodes = rootElement.schema.node ?? []
  for (const child of childNodes) {
    setNodeParent(child, null)
  }
}

/**
 * Recursively set a field on each node of the tree pointing to the node's parent.
 *
 * @param node - The child node.
 * @param parent - The parent node.
 */
function setNodeParent(node: NodeElement, parent: NodeElement | null): void {
  // Assume that we've already run this function if so.
  if ('$parent' in node) {
    return
  }
  node.$parent = parent
  const childNodes = node.node ?? []
  for (const child of childNodes) {
    setNodeParent(child, node)
  }
}
