import type SchemaEntry from '../entries/schemaEntry'
import SchemaEntryManager from '../entries/schemaEntryManager'
import SchemaEntryWithAttributes from '../entries/schemaEntryWithAttributes'
import type SchemaAttribute from '../entries/attribute'
import {
  getElementName,
  type DefinitionElement,
  type NamedElement,
  type HedSchemaXMLCollection,
  type HedSchemaXMLObject,
  type HedSchemaRootElement,
  type PropertyElement,
  type SchemaAttributeElement,
  type UnitClassElement,
  getElementDescription,
} from '../xmlType'

import { IssueError } from '../../issues/issues'

/**
 * The element type of each definition category.
 */
type DefinitionElementTypes = {
  unitClass: UnitClassElement
  unitModifier: DefinitionElement
  valueClass: DefinitionElement
  schemaAttribute: SchemaAttributeElement
  property: PropertyElement
}

/**
 * Retrieve the definition elements of a category in one schema.
 *
 * @param rootElement - The root XML element of the schema.
 * @param category - The definition category (e.g. "unitClass").
 * @returns The definition elements.
 */
export function getDefinitionElements<K extends keyof DefinitionElementTypes>(
  rootElement: HedSchemaRootElement,
  category: K,
): DefinitionElementTypes[K][] {
  const categoryTagName = `${category}Definition`
  const categoryParentTagName = `${categoryTagName}s`
  // An empty section (<propertyDefinitions/> in an unpartnered library) has no definition elements.
  const sections = rootElement as unknown as Record<string, Record<string, unknown> | undefined>
  const definitions = sections[categoryParentTagName]?.[categoryTagName]
  if (definitions === undefined || definitions === null) {
    return []
  }
  return (Array.isArray(definitions) ? definitions : [definitions]).filter(
    (element) => typeof element === 'object',
  ) as DefinitionElementTypes[K][]
}

/**
 * A parser for a specific {@link SchemaEntry} subtype.
 *
 * @typeParam T - The subclass of {@link SchemaEntry} the implementation parses.
 */
/**
 * The inLibrary accessors of an entry that has attributes.
 */
type MaybeWithAttributes = {
  hasAttribute?: (attributeName: string) => boolean
  getAttributeValues?: (attributeName: string) => string[] | undefined
}

/**
 * Whether an entry is an element of the standard schema partner: one without the inLibrary attribute.
 *
 * @param entry - A schema entry, or undefined for none.
 * @returns Whether the entry has attributes and inLibrary is not among them.
 */
export function isPartnerEntry(entry: SchemaEntry | undefined): boolean {
  const withAttributes = entry as unknown as MaybeWithAttributes | undefined
  return typeof withAttributes?.hasAttribute === 'function' && !withAttributes.hasAttribute('inLibrary')
}

/**
 * Add the libraries that declare an element again to the inLibrary values of the entry kept for it.
 *
 * @remarks
 * An element that several library schemas of a group declare equivalently is kept once; its inLibrary attribute
 * names every library that contributes it.
 *
 * @param existingEntry - The entry kept.
 * @param newEntry - An equivalent declaration of the same element.
 */
export function addContributors(existingEntry: SchemaEntry, newEntry: SchemaEntry): void {
  const kept = (existingEntry as unknown as MaybeWithAttributes).getAttributeValues?.('inLibrary')
  const added = (newEntry as unknown as MaybeWithAttributes).getAttributeValues?.('inLibrary')
  if (kept === undefined || added === undefined) {
    return
  }
  for (const library of added) {
    if (!kept.includes(library)) {
      // The value array is shared by the entry's attribute maps, so it is extended in place.
      kept.push(library)
    }
  }
}

export abstract class SchemaEntryParser<T extends SchemaEntry> {
  /**
   * The collection of XML data for a given prefix.
   */
  protected readonly xmlCollection: HedSchemaXMLCollection

  /**
   * The map of names to entry objects for this entry type.
   */
  protected readonly entryTypeMap: Map<string, T>

  /**
   * The keys of entryTypeMap by lower-cased name, when names of this entry type are case-insensitive.
   */
  private readonly _storedNames: Map<string, string>

  /**
   * The spelling of each lower-cased name in the first schema of the version specification that declares it, when the
   * entry type keeps the first listed spelling.
   */
  private readonly _preferredSpellings: Map<string, string>

  /**
   * Constructor.
   *
   * @param xmlCollection - A collection of XML data for a given prefix.
   */
  protected constructor(xmlCollection: HedSchemaXMLCollection) {
    this.xmlCollection = xmlCollection
    this.entryTypeMap = new Map<string, T>()
    this._storedNames = new Map<string, string>()
    this._preferredSpellings = new Map<string, string>()
  }

  /**
   * Whether the names of this entry type are case-insensitive (HED specification 3.1.5).
   *
   * @remarks
   * Unit class, value class, schema attribute and schema property names are; unit modifier names are not, and tags
   * are handled by their own parser.
   */
  protected get caseInsensitiveNames(): boolean {
    return false
  }

  /**
   * Whether a name written with different capitalization in two schemas takes the spelling of the first listed
   * schema: for every case-insensitive entry type, including tags, whose parser keys them itself.
   */
  protected get keepsFirstListedSpelling(): boolean {
    return this.caseInsensitiveNames
  }

  /**
   * The names of this entry type that the validator knows, in the spelling it uses (see {@link knownNames}).
   *
   * @remarks
   * A known name takes this spelling whatever case the schemas write it in, before the first-listed spelling applies.
   */
  protected get codeSpellings(): readonly string[] {
    return []
  }

  /**
   * The name under which a new entry of this name is built.
   *
   * @remarks
   * A name written with different capitalization in two schemas of a namespace group takes the spelling of the first
   * schema in the version specification that declares it (HED specification 3.1.2.4). The schemas are parsed in
   * another order (the base schema, then the merged and then the unmerged libraries), so the spellings are collected
   * from the listed order before parsing.
   *
   * @param name - The name as written.
   * @returns The name to build the entry with.
   */
  protected _preferredName(name: string): string {
    return this._preferredSpellings.get(name.toLowerCase()) ?? name
  }

  /**
   * Collect the spelling of each case-insensitive name from the schemas in the order of the version specification.
   */
  protected _collectPreferredSpellings(): void {
    if (!this.keepsFirstListedSpelling) {
      return
    }
    for (const name of this.codeSpellings) {
      this._preferSpelling(name)
    }
    // The elements of the standard schema partner have the partner's spelling, not that of a merged library file's
    // copy of it.
    if (this.xmlCollection.standardSchema !== undefined) {
      for (const name of this._definitionNames(this.xmlCollection.standardSchema)) {
        this._preferSpelling(name)
      }
    }
    for (const schemaXml of this.xmlCollection.listedSchemas) {
      for (const name of this._definitionNames(schemaXml)) {
        this._preferSpelling(name)
      }
    }
  }

  /**
   * Record a spelling for a name unless one is already recorded.
   *
   * @param name - The name as written.
   */
  protected _preferSpelling(name: string): void {
    if (!this._preferredSpellings.has(name.toLowerCase())) {
      this._preferredSpellings.set(name.toLowerCase(), name)
    }
  }

  /**
   * The names of the definitions of this entry type in one schema.
   *
   * @param schemaXml - The XML for a specific schema.
   * @returns The names as written.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected _definitionNames(schemaXml: HedSchemaXMLObject): string[] {
    return []
  }

  /**
   * The name under which an entry of this name is or would be stored.
   *
   * @remarks
   * For a case-insensitive entry type, a name that differs from a stored one only in capitalization is the same name
   * (HED specification 3.1.5), and the stored spelling, that of the first schema that declares the element, is kept
   * (HED specification 3.1.2.4).
   *
   * @param name - The name as written.
   * @returns The key of entryTypeMap for that name.
   */
  protected _storedName(name: string): string {
    if (!this.caseInsensitiveNames) {
      return name
    }
    return this._storedNames.get(name.toLowerCase()) ?? name
  }

  /**
   * Parse this entry type across all schemas in the collection.
   *
   * @returns An entry manager for this entry type.
   * @internal
   */
  public parse(): SchemaEntryManager<T> {
    this._collectPreferredSpellings()
    this._preprocessSchemas(this.xmlCollection)
    for (const schema of this.xmlCollection) {
      this._parseSchema(schema)
    }
    this._addCustomEntries()
    this._orderContributors()
    return new SchemaEntryManager(this.entryTypeMap, this.caseInsensitiveNames)
  }

  /**
   * Put the inLibrary values of every entry in the order of the version specification.
   *
   * @remarks
   * The schemas are parsed in another order (the base schema, then the merged and then the unmerged libraries), so the
   * libraries that contribute a shared element are first recorded in parse order.
   */
  protected _orderContributors(): void {
    const listed = this.xmlCollection.listedSchemas
      .map((schemaXml) => schemaXml.HED.$.library?.toLowerCase())
      .filter((library): library is string => library !== undefined)
    const rank = (library: string): number => {
      const index = listed.indexOf(library)
      return index === -1 ? listed.length : index
    }
    for (const entry of this._entriesWithContributors()) {
      const values = (entry as unknown as MaybeWithAttributes).getAttributeValues?.('inLibrary')
      if (values !== undefined && values.length > 1) {
        // Sorted in place: the value array is shared by the entry's attribute maps.
        values.sort((first, second) => rank(first) - rank(second))
      }
    }
  }

  /**
   * The entries whose inLibrary values are put in listing order.
   *
   * @returns The parsed entries.
   */
  protected _entriesWithContributors(): Iterable<SchemaEntry> {
    return this.entryTypeMap.values()
  }

  /**
   * Add a new entry while checking for duplicates.
   *
   * @remarks
   * An existing declaration of the same name is kept if the new one is equivalent to it. For a case-insensitive entry
   * type, a name differing only in capitalization is the same name, and the existing spelling is kept.
   *
   * @param newEntryName - The entry name.
   * @param newEntry - The new entry object to add.
   */
  protected addEntry(newEntryName: string, newEntry: T): void {
    const storedName = this._storedName(newEntryName)
    if (this.entryTypeMap.has(storedName)) {
      const existingEntry = this.entryTypeMap.get(storedName)!
      if (isPartnerEntry(newEntry) && isPartnerEntry(existingEntry)) {
        // Both are the standard schema partner's element, one of them a merged library file's copy of it: the first
        // is kept and they are not compared, since loading does not check that the copy is unchanged.
        return
      }
      if (!newEntry.equivalent(existingEntry)) {
        IssueError.generateAndThrow('lazyPartneredSchemasShareEntry', { entryName: newEntryName })
      }
      addContributors(existingEntry, newEntry)
    } else {
      this.entryTypeMap.set(newEntryName, newEntry)
      if (this.caseInsensitiveNames) {
        this._storedNames.set(newEntryName.toLowerCase(), newEntryName)
      }
    }
  }

  /**
   * Preprocess the schema collection.
   *
   * @param schemaXml - The XML collection.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected _preprocessSchemas(schemaXml: HedSchemaXMLCollection): void {}

  /**
   * Parse this entry type for a specific schema.
   *
   * @param schemaXml - The XML for a specific schema.
   */
  protected abstract _parseSchema(schemaXml: HedSchemaXMLObject): void

  /**
   * Add any custom entries required by the platform to support old versions.
   */
  protected _addCustomEntries(): void {}
}

export abstract class SchemaEntryWithAttributesParser<
  T extends SchemaEntryWithAttributes,
> extends SchemaEntryParser<T> {
  protected readonly attributes: SchemaEntryManager<SchemaAttribute>

  protected constructor(xmlCollection: HedSchemaXMLCollection, attributes: SchemaEntryManager<SchemaAttribute>) {
    super(xmlCollection)
    this.attributes = attributes
  }

  protected _parseDefinitions(
    definitionElements: Iterable<DefinitionElement>,
  ): [Map<string, Set<SchemaAttribute>>, Map<string, Map<SchemaAttribute, string[]>>, Map<string, string | undefined>] {
    return this._parseAttributeElements(definitionElements, getElementName, this.caseInsensitiveNames)
  }

  /**
   * Parse the attributes and descriptions of a list of elements.
   *
   * @param elements - The XML elements.
   * @param namer - A function giving the name of an element.
   * @param foldCase - Whether the names are case-insensitive (HED specification 3.1.5).
   * @returns The boolean attributes, value attributes, and descriptions of the elements, keyed by name.
   */
  protected _parseAttributeElements(
    elements: Iterable<DefinitionElement>,
    namer: (element: NamedElement) => string,
    foldCase: boolean = false,
  ): [Map<string, Set<SchemaAttribute>>, Map<string, Map<SchemaAttribute, string[]>>, Map<string, string | undefined>] {
    const booleanAttributeDefinitions = new Map<string, Set<SchemaAttribute>>()
    const valueAttributeDefinitions = new Map<string, Map<SchemaAttribute, string[]>>()
    const descriptions = new Map<string, string | undefined>()
    const namesHere = new Set<string>()

    for (const element of elements) {
      const elementName = namer(element)
      // A name listed twice in one schema is a compliance error of that schema, which loads anyway (specification
      // 3.1.2.4); the first declaration is kept, so only one declaration per schema reaches the merge comparison.
      const duplicateKey = foldCase ? elementName.toLowerCase() : elementName
      if (namesHere.has(duplicateKey)) {
        continue
      }
      namesHere.add(duplicateKey)
      const [booleanAttributes, valueAttributes] = this._parseAttributeElement(element)

      booleanAttributeDefinitions.set(elementName, booleanAttributes)
      valueAttributeDefinitions.set(elementName, valueAttributes)
      descriptions.set(elementName, getElementDescription(element))
    }

    return [booleanAttributeDefinitions, valueAttributeDefinitions, descriptions]
  }

  private _parseAttributeElement(element: DefinitionElement): [Set<SchemaAttribute>, Map<SchemaAttribute, string[]>] {
    const booleanAttributes = new Set<SchemaAttribute>()
    const valueAttributes = new Map<SchemaAttribute, string[]>()

    const tagAttributes = element.attribute ?? []

    for (const tagAttribute of tagAttributes) {
      const attributeName = getElementName(tagAttribute)
      const attribute = this.attributes.getEntry(attributeName)
      if (!attribute) {
        // An attribute the schema does not define is a compliance error of that schema, which loads anyway
        // (specification 3.1.2.4); the attribute is ignored.
        continue
      }
      if (tagAttribute.value === undefined) {
        booleanAttributes.add(attribute)
        continue
      }
      // The values of inLibrary are library names, which are recorded in lowercase.
      const values = tagAttribute.value.map((value) =>
        attribute.name === 'inLibrary' ? value._.toString().toLowerCase() : value._.toString(),
      )
      // An element may hold several <attribute> elements of one name, in any case; their values are combined, and a
      // value that an earlier element already gave is not repeated.
      valueAttributes.set(
        attribute,
        SchemaEntryWithAttributes.appendValues(attribute, valueAttributes.get(attribute) ?? [], values),
      )
    }

    return [booleanAttributes, valueAttributes]
  }

  /**
   * Give the elements of an unmerged library schema the inLibrary attribute that its merged file carries.
   *
   * @remarks
   * An unmerged file holds only its library's elements, except that it may name an element of its standard schema
   * partner again to extend it (a partner unit class it adds units to); such an element stays the partner's. An
   * element that an earlier library declared is marked, so that this library is added to its contributors.
   *
   * @param schemaXml - The XML of the schema being parsed.
   * @param valueAttributeDefinitions - The value attributes by name, modified in place.
   * @param isPartnerElement - Whether the named element is one of the standard schema partner's, parsed earlier.
   */
  protected _addInLibrary(
    schemaXml: HedSchemaXMLObject,
    valueAttributeDefinitions: Map<string, Map<SchemaAttribute, string[]>>,
    isPartnerElement: (name: string) => boolean,
  ): void {
    const library = schemaXml.HED.$.library
    const inLibrary = this.attributes.getEntry('inLibrary')
    if (schemaXml.HED.$.unmerged !== true || library === undefined || inLibrary === undefined) {
      return
    }
    for (const [name, valueAttributes] of valueAttributeDefinitions) {
      if (!isPartnerElement(name) && !valueAttributes.has(inLibrary)) {
        valueAttributes.set(inLibrary, [library.toLowerCase()])
      }
    }
  }
}

export abstract class SchemaDefinitionEntryParser<
  T extends SchemaEntryWithAttributes,
> extends SchemaEntryWithAttributesParser<T> {
  protected override _parseSchema(schemaXml: HedSchemaXMLObject): void {
    const definitions = this._getDefinitions(schemaXml)
    const [booleanAttributeDefinitions, valueAttributeDefinitions, descriptions] = this._parseDefinitions(definitions)
    this._addInLibrary(schemaXml, valueAttributeDefinitions, (name) =>
      isPartnerEntry(this.entryTypeMap.get(this._storedName(name))),
    )
    for (const [name, valueAttributes] of valueAttributeDefinitions) {
      const booleanAttributes = booleanAttributeDefinitions.get(name) ?? new Set<SchemaAttribute>()
      const description = descriptions.get(name)
      const existing = this.entryTypeMap.get(this._storedName(name))
      if (schemaXml.HED.$.unmerged === true && existing !== undefined && !existing.hasAttribute('inLibrary')) {
        // An unmerged partnered library MUST NOT use a name of its standard partner (specification 7.4.1), except a
        // unit class it names only to add units; such a library cannot be loaded (specification 3.1.2.4).
        if (this._extendsPartnerEntry(description, booleanAttributes, valueAttributes)) {
          continue
        }
        IssueError.generateAndThrow('lazyPartneredSchemaOverloadsStandardEntry', { entryName: name })
      }
      const entryName = this._preferredName(name)
      this.addEntry(entryName, this._buildEntry(entryName, description, booleanAttributes, valueAttributes))
    }
  }

  protected override _definitionNames(schemaXml: HedSchemaXMLObject): string[] {
    return this._getDefinitions(schemaXml).map(getElementName)
  }

  /**
   * Whether an unmerged library's declaration with the name of a partner element only extends that element.
   *
   * @param description - The declaration's description.
   * @param booleanAttributes - The declaration's boolean attributes.
   * @param valueAttributes - The declaration's value attributes.
   * @returns Whether the declaration extends the partner element. Only a unit class can be extended (with units).
   */
  protected _extendsPartnerEntry(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    description: string | undefined,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    booleanAttributes: Set<SchemaAttribute>,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    valueAttributes: Map<SchemaAttribute, string[]>,
  ): boolean {
    return false
  }

  protected abstract _getDefinitions(schemaXml: HedSchemaXMLObject): DefinitionElement[]

  protected abstract _buildEntry(
    name: string,
    description: string | undefined,
    booleanAttributes: Set<SchemaAttribute>,
    valueAttributes: Map<SchemaAttribute, string[]>,
  ): T
}
