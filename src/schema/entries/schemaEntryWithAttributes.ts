import SchemaEntry from './schemaEntry'
import type SchemaAttribute from './attribute'
import { IssueError } from '../../issues/issues'

/**
 * A generic schema entry with schema attributes.
 */
export default class SchemaEntryWithAttributes extends SchemaEntry {
  /**
   * The set of attribute names to ignore when checking for equality.
   */
  private static readonly IGNORED_ATTRIBUTES: Set<string> = new Set([
    'inLibrary', // Checked separately
    'hedId', // Will always differ
  ])

  /**
   * Value attributes whose values are names of case-insensitive schema elements (tags, unit classes and value
   * classes), so they are compared without regard to case. Any other attribute whose
   * definition has tagRange, unitClassRange or valueClassRange is compared the same way.
   */
  private static readonly CASE_INSENSITIVE_VALUE_ATTRIBUTES: Set<string> = new Set([
    'unitClass',
    'valueClass',
    'relatedTag',
    'suggestedTag',
    'rooted',
  ])

  /**
   * The lower-cased names in IGNORED_ATTRIBUTES.
   */
  private static readonly IGNORED_FOLDED: Set<string> = new Set(
    [...SchemaEntryWithAttributes.IGNORED_ATTRIBUTES].map((name) => name.toLowerCase()),
  )

  /**
   * Schema properties saying that the values of an attribute are tag, unit class or value class names.
   */
  private static readonly NAME_RANGE_PROPERTIES: Set<string> = new Set([
    'tagRange',
    'unitClassRange',
    'valueClassRange',
  ])

  /**
   * The lower-cased names in CASE_INSENSITIVE_VALUE_ATTRIBUTES.
   */
  private static readonly CASE_INSENSITIVE_VALUE_FOLDED: Set<string> = new Set(
    [...SchemaEntryWithAttributes.CASE_INSENSITIVE_VALUE_ATTRIBUTES].map((name) => name.toLowerCase()),
  )

  /**
   * The set of boolean attributes this schema entry has.
   */
  readonly booleanAttributes: Set<SchemaAttribute>

  /**
   * The collection of value attributes this schema entry has.
   */
  readonly valueAttributes: Map<SchemaAttribute, string[]>

  /**
   * The set of boolean attribute names this schema entry has.
   */
  readonly booleanAttributeNames: Set<string>

  /**
   * The collection of value attribute names this schema entry has.
   */
  readonly valueAttributeNames: Map<string, string[]>

  /**
   * The boolean attribute names, lower-cased: schema attribute names are case-insensitive (HED specification 3.1.5).
   */
  private readonly _foldedBooleanAttributeNames: Set<string>

  /**
   * The value attributes by lower-cased name.
   */
  private readonly _foldedValueAttributeNames: Map<string, string[]>

  constructor(
    name: string,
    description: string | undefined,
    booleanAttributes: Set<SchemaAttribute>,
    valueAttributes: Map<SchemaAttribute, string[]>,
  ) {
    super(name, description)
    this.booleanAttributes = booleanAttributes
    this.valueAttributes = valueAttributes
    this.booleanAttributeNames = new Set()
    for (const attribute of this.booleanAttributes) {
      this.booleanAttributeNames.add(attribute.name)
    }
    this.valueAttributeNames = new Map()
    for (const [attributeName, value] of this.valueAttributes) {
      this.valueAttributeNames.set(attributeName.name, value)
    }
    this._foldedBooleanAttributeNames = new Set([...this.booleanAttributeNames].map((name) => name.toLowerCase()))
    this._foldedValueAttributeNames = new Map(
      [...this.valueAttributeNames].map(([name, value]) => [name.toLowerCase(), value]),
    )
  }

  /**
   * Determine if this schema entry is equivalent to another schema entry.
   *
   * @remarks
   *
   * Entries with attributes are equivalent if they have the same name, description, boolean attributes, and value
   * attributes (by name, values in any order), ignoring inLibrary and hedId. Attributes are compared by name, so
   * entries of two separately loaded schemas can be compared.
   *
   * @param other - A schema entry to compare with this one.
   * @returns Whether the other entry is equivalent to this schema entry.
   */
  public override equivalent(other: unknown): boolean {
    if (!(other instanceof SchemaEntryWithAttributes)) {
      return false
    }
    if (!super.equivalent(other)) {
      return false
    }
    if (this._foldedBooleanAttributeNames.symmetricDifference(other._foldedBooleanAttributeNames).size > 0) {
      return false
    }
    // Attribute names are compared lower-cased (HED specification 3.1.5).
    const compared = (entry: SchemaEntryWithAttributes): [string, string[]][] =>
      [...entry._foldedValueAttributeNames].filter(([name]) => !SchemaEntryWithAttributes.IGNORED_FOLDED.has(name))
    const ours = compared(this)
    const theirs = new Map(compared(other))
    if (ours.length !== theirs.size) {
      return false
    }
    // The values of attributes such as relatedTag, unitClass and valueClass are tag, unit class and value class
    // names, which are case-insensitive.
    const foldCase = (name: string, values: string[]): string[] =>
      this.namesElements(name) ? values.map((value) => String(value).toLowerCase()) : values
    return ours.every(
      ([name, values]) =>
        theirs.has(name) &&
        SchemaEntryWithAttributes.sameValues(foldCase(name, theirs.get(name)!), foldCase(name, values)),
    )
  }

  /**
   * Whether the values of a schema attribute are names of case-insensitive elements (tags, unit classes, value
   * classes).
   *
   * @param attribute - The schema attribute.
   * @returns Whether the attribute is listed in CASE_INSENSITIVE_VALUE_ATTRIBUTES or its definition has a range
   *   property naming tags, unit classes or value classes.
   */
  public static valuesNameElements(attribute: SchemaAttribute): boolean {
    return (
      SchemaEntryWithAttributes.CASE_INSENSITIVE_VALUE_FOLDED.has(attribute.name.toLowerCase()) ||
      [...attribute.properties].some((property) => SchemaEntryWithAttributes.NAME_RANGE_PROPERTIES.has(property.name))
    )
  }

  /**
   * Add the values of another declaration of an attribute to those already collected, leaving out any value
   * already there.
   *
   * @remarks
   * The values of an attribute that names elements are compared without regard to case. The values within one
   * declaration are kept as written.
   *
   * @param attribute - The schema attribute.
   * @param existing - The values already collected.
   * @param added - The values of the other declaration.
   * @returns The combined values.
   */
  public static appendValues(
    attribute: SchemaAttribute,
    existing: readonly string[],
    added: readonly string[],
  ): string[] {
    const fold = SchemaEntryWithAttributes.valuesNameElements(attribute)
      ? (value: string): string => String(value).toLowerCase()
      : (value: string): string => String(value)
    const present = new Set(existing.map(fold))
    return [...existing, ...added.filter((value) => !present.has(fold(value)))]
  }

  /**
   * Determine whether the values of one of this entry's value attributes are names of case-insensitive elements.
   *
   * @param foldedName The lower-cased attribute name.
   * @returns Whether the attribute is listed in CASE_INSENSITIVE_VALUE_ATTRIBUTES or its definition has a range
   *   property naming tags, unit classes or value classes.
   */
  private namesElements(foldedName: string): boolean {
    if (SchemaEntryWithAttributes.CASE_INSENSITIVE_VALUE_FOLDED.has(foldedName)) {
      return true
    }
    for (const attribute of this.valueAttributes.keys()) {
      if (attribute.name.toLowerCase() === foldedName) {
        return [...attribute.properties].some((property) =>
          SchemaEntryWithAttributes.NAME_RANGE_PROPERTIES.has(property.name),
        )
      }
    }
    return false
  }

  /**
   * Determine whether two lists of attribute values hold the same values in any order.
   *
   * @param first - The first list of values.
   * @param second - The second list of values.
   * @returns Whether the lists hold the same values.
   */
  private static sameValues(first: readonly string[], second: readonly string[]): boolean {
    if (first.length !== second.length) {
      return false
    }
    const sorted = (values: readonly string[]): string[] => [...values].map(String).sort((a, b) => a.localeCompare(b))
    const sortedFirst = sorted(first)
    const sortedSecond = sorted(second)
    return sortedFirst.every((value, index) => value === sortedSecond[index])
  }

  /**
   * Whether this schema entry has this attribute (by name, without regard to case).
   *
   * @param attributeName - The attribute to check for.
   * @returns Whether this schema entry has this attribute.
   */
  public hasAttribute(attributeName: string): boolean {
    const folded = attributeName.toLowerCase()
    return this._foldedBooleanAttributeNames.has(folded) || this._foldedValueAttributeNames.has(folded)
  }

  /**
   * Whether this schema entry has this boolean attribute (by name, without regard to case).
   *
   * @param attributeName - The attribute to check for.
   * @returns Whether this schema entry has this attribute.
   */
  public override hasBooleanAttribute(attributeName: string): boolean {
    return this._foldedBooleanAttributeNames.has(attributeName.toLowerCase())
  }

  /**
   * Retrieve a single value of a value attribute (by name, without regard to case) on this schema entry, throwing an
   * error if more than one value exists.
   *
   * @param attributeName - The attribute whose value should be returned.
   * @returns The value of the attribute.
   * @throws {IssueError} If the attribute has more than one value.
   */
  public getSingleAttributeValue(attributeName: string): string | undefined {
    const attributeValues = this._foldedValueAttributeNames.get(attributeName.toLowerCase())
    if (attributeValues === undefined) {
      return undefined
    } else if (attributeValues.length > 1) {
      IssueError.generateAndThrowInternalError(
        `More than one value exists for attribute ${attributeName}, when only one value was expected.`,
      )
    }
    return attributeValues[0]
  }

  /**
   * Retrieve all values of a value attribute (by name, without regard to case) on this schema entry.
   *
   * @param attributeName - The attribute whose value should be returned.
   * @returns The values of the attribute.
   */
  public getAttributeValues(attributeName: string): string[] | undefined {
    return this._foldedValueAttributeNames.get(attributeName.toLowerCase())
  }
}
