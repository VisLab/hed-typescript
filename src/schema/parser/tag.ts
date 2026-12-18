import flattenDeep from 'lodash/flattenDeep'
import zip from 'lodash/zip'

import { getElementName, type HedSchemaXMLCollection, type HedSchemaXMLObject, type NodeElement } from '../xmlType'
import { SchemaEntryWithAttributesParser, addContributors, isPartnerEntry } from './schemaEntry'
import SchemaEntryWithAttributes from '../entries/schemaEntryWithAttributes'
import { RESERVED_TAG_NAMES } from '../knownNames'
import type SchemaEntryManager from '../entries/schemaEntryManager'

import type SchemaUnitClass from '../entries/unitClass'
import type SchemaValueClass from '../entries/valueClass'
import type SchemaAttribute from '../entries/attribute'
import SchemaTag from '../entries/tag'
import SchemaValueTag from '../entries/valueTag'

import { IssueError } from '../../issues/issues'

const lc = (str: string) => str.toLowerCase()

/**
 * The value attributes that tags inherit as well as the boolean ones (processRecursiveValueAttributes).
 */
const INHERITED_VALUE_ATTRIBUTES = ['isPartOf', 'relatedTag', 'suggestedTag']

export default class TagParser extends SchemaEntryWithAttributesParser<SchemaTag> {
  private readonly unitClasses: SchemaEntryManager<SchemaUnitClass>
  private readonly valueClasses: SchemaEntryManager<SchemaValueClass>
  private schemaTags: Map<string, SchemaTag>

  public constructor(
    xmlCollection: HedSchemaXMLCollection,
    attributes: SchemaEntryManager<SchemaAttribute>,
    unitClasses: SchemaEntryManager<SchemaUnitClass>,
    valueClasses: SchemaEntryManager<SchemaValueClass>,
  ) {
    super(xmlCollection, attributes)
    this.unitClasses = unitClasses
    this.valueClasses = valueClasses
  }

  /**
   * Tag names are case-insensitive, and a tag written with different capitalization in two schemas takes the
   * spelling of the first listed one (HED specification 3.1.2.4). The tags are keyed lower-cased by this parser.
   */
  protected override get keepsFirstListedSpelling(): boolean {
    return true
  }

  protected override _definitionNames(schemaXml: HedSchemaXMLObject): string[] {
    return [...this.getShortTags(this.getAllTags(schemaXml)).values()]
  }

  /**
   * Collect the spelling of each tag name.
   *
   * @remarks
   * The reserved tags take the spelling of reserved_tags.json, which is that of every standard schema, even when a
   * supplied standard schema file writes one in other case: the checks of reserved tags compare exact names. The
   * other tags of the standard schema take the spelling of the standard partner's own file: a merged library file's
   * copy of the standard is not a source of spellings. A tag that libraries contribute takes the spelling of the
   * first listed schema that declares it.
   */
  protected override _collectPreferredSpellings(): void {
    for (const name of RESERVED_TAG_NAMES) {
      this._preferSpelling(name)
      this._preferSpelling(name + '-#')
    }
    const standard = this.xmlCollection.standardSchema
    if (standard !== undefined) {
      for (const name of this._definitionNames(standard)) {
        this._preferSpelling(name)
      }
    }
    const listed = this.xmlCollection.listedSchemas
    for (const schemaXml of listed) {
      if (schemaXml !== standard) {
        for (const name of this._libraryTagNames(schemaXml)) {
          this._preferSpelling(name)
        }
      }
    }
    // Without the partner, the other standard tags of a merged file keep the spelling of the first listed one.
    for (const schemaXml of listed) {
      for (const name of this._definitionNames(schemaXml)) {
        this._preferSpelling(name)
      }
    }
  }

  /**
   * The names of the tags a library schema contributes: every tag of an unmerged file, and the tags with inLibrary
   * of a merged one.
   *
   * @param schemaXml - The XML for a specific schema.
   * @returns The shortened tag names as written.
   */
  private _libraryTagNames(schemaXml: HedSchemaXMLObject): string[] {
    if (schemaXml.HED.$?.library === undefined) {
      return []
    }
    const shortTags = this.getShortTags(this.getAllTags(schemaXml))
    if (schemaXml.HED.$?.unmerged === true) {
      return [...shortTags.values()]
    }
    const hasInLibrary = (element: NodeElement): boolean =>
      (element.attribute ?? []).some((attribute) => getElementName(attribute).toLowerCase() === 'inlibrary')
    return [...shortTags].filter(([element]) => hasInLibrary(element)).map(([, name]) => name)
  }

  /**
   * Parse the schema's tags.
   */
  protected override _parseSchema(schemaXml: HedSchemaXMLObject): void {
    const tags = this.getAllTags(schemaXml)
    const allShortTags = this.getShortTags(tags)
    const shortTags = TagParser.firstOfEachName(allShortTags)
    const parentMap = this.generateParentMap(shortTags, allShortTags)
    const [booleanAttributeDefinitions, valueAttributeDefinitions, descriptions] = this._parseAttributeElements(
      shortTags.keys(),
      (element: NodeElement) => shortTags.get(element) ?? '',
    )
    // A library never extends a tag of its partner by naming it again, so every tag of an unmerged file is marked;
    // one that redeclares a partner tag is then rejected as in the merged form (addEntry).
    this._addInLibrary(schemaXml, valueAttributeDefinitions, () => false)
    this.processRootedElements(parentMap, valueAttributeDefinitions)

    const tagUnitClassDefinitions = this.processTagUnitClasses(shortTags, valueAttributeDefinitions)
    const tagValueClassDefinitions = this.processTagValueClasses(shortTags, valueAttributeDefinitions)
    this.processRecursiveAttributes(parentMap, booleanAttributeDefinitions)
    this.processRecursiveValueAttributes(parentMap, valueAttributeDefinitions)

    this.createSchemaTags(
      booleanAttributeDefinitions,
      valueAttributeDefinitions,
      descriptions,
      tagUnitClassDefinitions,
      tagValueClassDefinitions,
      parentMap,
    )
    this.mergeSchemaEntries()
  }

  /**
   * Retrieve all the tags in the schema.
   *
   * @returns The tag names and XML elements.
   */
  private getAllTags(schemaXml: HedSchemaXMLObject): Map<NodeElement, string> {
    const nodeRoot = schemaXml.HED.schema
    const tagElements = []
    const tagElementChildren = nodeRoot.node
    tagElements.push(...flattenDeep(tagElementChildren.map((child) => this.getAllChildTags(child, false))))
    const tags = tagElements.map((element) => getElementName(element))
    return new Map(zip(tagElements, tags) as [NodeElement, string][])
  }

  private getAllChildTags(parentElement: NodeElement, excludeTakeValueTags = true): NodeElement[] {
    if (excludeTakeValueTags && getElementName(parentElement) === '#') {
      return []
    }
    const childTags = [parentElement]
    const tagElementChildren = parentElement.node ?? []
    return childTags.concat(
      flattenDeep(tagElementChildren.map((child) => this.getAllChildTags(child, excludeTakeValueTags))),
    )
  }

  /**
   * Generate the map from tag elements to shortened tag names.
   *
   * @param tags - The map from tag elements to tag strings.
   * @returns The map from tag elements to shortened tag names.
   */
  private getShortTags(tags: Map<NodeElement, string>): Map<NodeElement, string> {
    const shortTags = new Map<NodeElement, string>()
    for (const tagElement of tags.keys()) {
      const shortKey =
        getElementName(tagElement) === '#' ? TagParser.getParentTagName(tagElement) + '-#' : getElementName(tagElement)
      shortTags.set(tagElement, shortKey)
    }
    return shortTags
  }

  /**
   * Keep the first tag of each name in one schema.
   *
   * @remarks
   * Two tags of one name, or of names that differ only by case ("Item" under "Item"), are a compliance error of that
   * schema (SCHEMA_DUPLICATE_NODE), which loads anyway (specification 3.1.2.4). Tags are in document order, parents
   * first, so the first is kept and a later one, with its children, is dropped; the children of a dropped tag hang
   * under the kept tag of that name, so no tag becomes its own parent and only one declaration of a name per schema
   * reaches the merge comparison.
   *
   * @param shortTags - The map from tag elements to shortened tag names.
   * @returns The map from the kept tag elements to their shortened names.
   */
  private static firstOfEachName(shortTags: Map<NodeElement, string>): Map<NodeElement, string> {
    const kept = new Map<NodeElement, string>()
    const seen = new Set<string>()
    for (const [element, name] of shortTags) {
      if (!seen.has(lc(name))) {
        seen.add(lc(name))
        kept.set(element, name)
      }
    }
    return kept
  }

  private static getParentTagName(tagElement: NodeElement): string {
    const parentTagElement = tagElement.$parent
    if (parentTagElement) {
      return getElementName(parentTagElement)
    } else {
      return ''
    }
  }

  /**
   * Generate a map from each tag name to its parent tag name.
   *
   * @param shortTags - The map from the kept tag elements to shortened tag names.
   * @param allShortTags - The map from every tag element, dropped duplicates included, to its shortened name.
   * @returns A map from each tag name to its parent tag name.
   */
  private generateParentMap(
    shortTags: Map<NodeElement, string>,
    allShortTags: Map<NodeElement, string>,
  ): Map<string, string> {
    const parentMap = new Map<string, string>()
    for (const tagElement of shortTags.keys()) {
      if (!tagElement.$parent) {
        continue
      }

      const tagName = lc(shortTags.get(tagElement) ?? '')
      const parentTagName = lc(allShortTags.get(tagElement.$parent) ?? '')
      parentMap.set(tagName, parentTagName)
    }
    return parentMap
  }

  private processRootedElements(
    parentMap: Map<string, string>,
    valueAttributeDefinitions: Map<string, Map<SchemaAttribute, string[]>>,
  ): void {
    const rootedAttribute = this.attributes.getEntry('rooted')
    if (!rootedAttribute) {
      return
    }
    for (const [shortName, valueAttributes] of valueAttributeDefinitions) {
      const root = valueAttributes.get(rootedAttribute)
      if (root) {
        // A rooted attribute with other than one value is a compliance error of the schema, which loads anyway
        // (specification 3.1.2.4): the first value is used.
        if (root.length > 0) {
          parentMap.set(lc(shortName), lc(root[0]))
        }
        valueAttributes.delete(rootedAttribute)
      }
    }
  }

  /**
   * Process unit classes in tags.
   *
   * @param shortTags - The map from tag elements to shortened tag names.
   * @param valueAttributeDefinitions - The map from shortened tag names to their value schema attributes.
   * @returns The map from shortened tag names to their unit classes.
   */
  private processTagUnitClasses(
    shortTags: Map<NodeElement, string>,
    valueAttributeDefinitions: Map<string, Map<SchemaAttribute, string[]>>,
  ): Map<string, SchemaUnitClass[]> {
    const tagUnitClassAttribute = this.attributes.getEntry('unitClass')
    const tagUnitClassDefinitions = new Map<string, SchemaUnitClass[]>()
    if (!tagUnitClassAttribute) {
      return tagUnitClassDefinitions
    }

    for (const tagName of shortTags.values()) {
      const valueAttributes = valueAttributeDefinitions.get(tagName)
      if (valueAttributes?.has(tagUnitClassAttribute)) {
        const tagUnitClasses =
          valueAttributes
            ?.get(tagUnitClassAttribute)
            ?.map((unitClassName) => {
              return this.unitClasses.getEntry(unitClassName)
            })
            .filter((unitClass) => unitClass !== undefined) ?? []
        tagUnitClassDefinitions.set(tagName, tagUnitClasses)
        valueAttributes.delete(tagUnitClassAttribute)
      }
    }

    return tagUnitClassDefinitions
  }

  /**
   * Process value classes in tags.
   *
   * @param shortTags - The map from tag elements to shortened tag names.
   * @param valueAttributeDefinitions - The map from shortened tag names to their value schema attributes.
   * @returns The map from shortened tag names to their value classes.
   */
  private processTagValueClasses(
    shortTags: Map<NodeElement, string>,
    valueAttributeDefinitions: Map<string, Map<SchemaAttribute, string[]>>,
  ): Map<string, SchemaValueClass[]> {
    const tagValueClassAttribute = this.attributes.getEntry('valueClass')
    const tagValueClassDefinitions = new Map<string, SchemaValueClass[]>()
    if (!tagValueClassAttribute) {
      return tagValueClassDefinitions
    }

    // A value class the schema does not define is a compliance fault, and older published schemas have such faults
    // (HED 8.0.0 gives Parameter-label/# and Timbre/# the undefined labelClass). The schema is never refused for
    // one: the reference is treated as textClass, or dropped if the schema has no textClass.
    const textClass = this.valueClasses.getEntry('textClass')
    for (const tagName of shortTags.values()) {
      const valueAttributes = valueAttributeDefinitions.get(tagName)
      if (valueAttributes?.has(tagValueClassAttribute)) {
        const tagValueClasses = new Set<SchemaValueClass>()
        for (const valueClassName of valueAttributes.get(tagValueClassAttribute) ?? []) {
          const valueClass = this.valueClasses.getEntry(valueClassName) ?? textClass
          if (valueClass !== undefined) {
            tagValueClasses.add(valueClass)
          }
        }
        tagValueClassDefinitions.set(tagName, [...tagValueClasses])
        // TODO: Uncomment once value validation uses value classes.
        // valueAttributes.delete(tagValueClassAttribute)
      }
    }

    return tagValueClassDefinitions
  }

  /**
   * Propagate recursive boolean attributes to descendant tags.
   *
   * @remarks
   * Descendants follow the parent map, which includes the tags placed by a "rooted" attribute, so a tag whose parent an
   * earlier schema of the group declared (a rooted tag of an unmerged library) inherits from that parent tag. "#"
   * children inherit nothing, and a tag with a "#" child does not inherit extensionAllowed.
   *
   * @param parentMap - The parent map (lowercase short names), with the rooted tags placed.
   * @param booleanAttributeDefinitions - The boolean attributes by short name, modified in place.
   */
  private processRecursiveAttributes(
    parentMap: Map<string, string>,
    booleanAttributeDefinitions: Map<string, Set<SchemaAttribute>>,
  ): void {
    const recursiveAttributes = new Set(this.attributes.filter(([, attribute]) => attribute.recursive).values())
    // The names are unique apart from case (_parseSchema).
    const namesByKey = new Map([...booleanAttributeDefinitions.keys()].map((name) => [lc(name), name]))
    const passedDown = new Map<string, Set<SchemaAttribute>>()
    // The recursive attributes a tag passes to its children: its own and those it inherits.
    const passedDownBy = (key: string): Set<SchemaAttribute> => {
      const known = passedDown.get(key)
      if (known !== undefined) {
        return known
      }
      // Marked before recursing, so a cycle in the parent map (rooted tags anchored on each other) ends.
      passedDown.set(key, new Set<SchemaAttribute>())
      const name = namesByKey.get(key)
      let attributes: Set<SchemaAttribute>
      if (name === undefined) {
        // A parent from an earlier schema of the group already carries everything it inherited.
        attributes =
          this.entryTypeMap.get(key)?.booleanAttributes.intersection(recursiveAttributes) ?? new Set<SchemaAttribute>()
      } else {
        const own = booleanAttributeDefinitions.get(name)!.intersection(recursiveAttributes)
        const parentKey = parentMap.get(key)
        attributes = parentKey === undefined ? own : own.union(passedDownBy(parentKey))
      }
      passedDown.set(key, attributes)
      return attributes
    }
    // A tag with a "#" child takes a value and cannot be extended, so it does not inherit extensionAllowed.
    const extensionAllowed = this.attributes.getEntry('extensionAllowed')
    const valueParents = new Set(
      [...booleanAttributeDefinitions.keys()]
        .filter((name) => name.endsWith('-#'))
        .map((name) => lc(name.slice(0, -2))),
    )
    for (const name of booleanAttributeDefinitions.keys()) {
      const parentKey = parentMap.get(lc(name))
      if (parentKey !== undefined && !name.endsWith('-#')) {
        let inherited = passedDownBy(parentKey)
        if (extensionAllowed !== undefined && valueParents.has(lc(name))) {
          inherited = inherited.difference(new Set([extensionAllowed]))
        }
        booleanAttributeDefinitions.set(name, booleanAttributeDefinitions.get(name)!.union(inherited))
      }
    }
  }

  /**
   * Propagate the recursive tag-relation attributes (isPartOf, relatedTag and suggestedTag) to descendant tags.
   *
   * The schema makes them inherited (no annotationProperty); no validation uses them, but they are part of each tag's
   * value attributes. A tag's own values come first, then those of its ancestors from the closest up, without
   * repeats, as in hed-python. Unlike the boolean attributes, a "#" child inherits them too. Descendants follow the
   * parent map, so a rooted tag inherits from its anchor.
   *
   * @param parentMap The parent map (lowercase short names), with the rooted tags placed.
   * @param valueAttributeDefinitions The value attributes by short name, modified in place.
   */
  private processRecursiveValueAttributes(
    parentMap: Map<string, string>,
    valueAttributeDefinitions: Map<string, Map<SchemaAttribute, string[]>>,
  ): void {
    const attributes = INHERITED_VALUE_ATTRIBUTES.map((name) => this.attributes.getEntry(name)).filter(
      (attribute): attribute is SchemaAttribute => attribute?.recursive === true,
    )
    if (attributes.length === 0) {
      return
    }
    // The names are unique apart from case (_parseSchema).
    const namesByKey = new Map([...valueAttributeDefinitions.keys()].map((name) => [lc(name), name]))
    const resolved = new Map<string, Map<SchemaAttribute, string[]>>()
    // The values of the inherited attributes of a tag: its own and those of its ancestors.
    const valuesOf = (key: string): Map<SchemaAttribute, string[]> => {
      const known = resolved.get(key)
      if (known !== undefined) {
        return known
      }
      // Marked before recursing, so a cycle in the parent map (rooted tags anchored on each other) ends.
      resolved.set(key, new Map<SchemaAttribute, string[]>())
      const name = namesByKey.get(key)
      const values = new Map<SchemaAttribute, string[]>()
      if (name === undefined) {
        // A parent from an earlier schema of the group already carries everything it inherited.
        const entry = this.entryTypeMap.get(key)
        for (const attribute of attributes) {
          const carried = entry?.valueAttributeNames.get(attribute.name)
          if (carried !== undefined) {
            values.set(attribute, carried)
          }
        }
      } else {
        const own = valueAttributeDefinitions.get(name)!
        const parentKey = parentMap.get(key)
        const inherited = parentKey === undefined ? new Map<SchemaAttribute, string[]>() : valuesOf(parentKey)
        for (const attribute of attributes) {
          // An inherited value already among the tag's own is not repeated, in any case for a name of an element.
          const combined = SchemaEntryWithAttributes.appendValues(
            attribute,
            [...new Set(own.get(attribute) ?? [])],
            inherited.get(attribute) ?? [],
          )
          if (combined.length > 0) {
            values.set(attribute, combined)
          }
        }
      }
      resolved.set(key, values)
      return values
    }
    for (const [name, own] of valueAttributeDefinitions) {
      for (const [attribute, values] of valuesOf(lc(name))) {
        own.set(attribute, values)
      }
    }
  }

  /**
   * Create the {@link SchemaTag} objects.
   *
   * @param booleanAttributeDefinitions - The map from shortened tag names to their boolean schema attributes.
   * @param valueAttributeDefinitions - The map from shortened tag names to their value schema attributes.
   * @param descriptions - The map from shortened tag names to their descriptions.
   * @param tagUnitClassDefinitions - The map from shortened tag names to their unit classes.
   * @param tagValueClassDefinitions - The map from shortened tag names to their value classes.
   * @param parentMap - The map from each tag name to its parent tag name.
   * @returns The map from lowercase shortened tag names to their tag objects.
   */
  private createSchemaTags(
    booleanAttributeDefinitions: Map<string, Set<SchemaAttribute>>,
    valueAttributeDefinitions: Map<string, Map<SchemaAttribute, string[]>>,
    descriptions: Map<string, string | undefined>,
    tagUnitClassDefinitions: Map<string, SchemaUnitClass[]>,
    tagValueClassDefinitions: Map<string, SchemaValueClass[]>,
    parentMap: Map<string, string>,
  ): void {
    this.schemaTags = new Map<string, SchemaTag>()
    // The tags not kept: a "#" that is skipped and every tag below it.
    const discarded = new Set<string>()

    for (const [name, valueAttributes] of valueAttributeDefinitions) {
      const booleanAttributes = booleanAttributeDefinitions.get(name) ?? new Set<SchemaAttribute>()
      const description = descriptions.get(name)
      const unitClasses = tagUnitClassDefinitions.get(name) ?? []
      const valueClasses = tagValueClassDefinitions.get(name) ?? []
      const parentTagName = parentMap.get(lc(name))
      if (parentTagName !== undefined && discarded.has(parentTagName)) {
        // A descendant of a "#" that is not kept is not kept either: a "#" has no children, a compliance error
        // of the schema, which loads anyway, and the descendant must not become a top-level tag.
        discarded.add(lc(name))
        continue
      }
      const entryName = this._preferredName(name)
      // A tag hangs under the parent an earlier schema of the group declared, which mergeSchemaEntries keeps over this
      // schema's equivalent copy. A "#" child keeps this schema's copy: under a kept parent it is either a duplicate,
      // compared as part of its parent in addEntry, or a new value child, which is rejected below.
      const parentTag =
        parentTagName === undefined
          ? undefined
          : name.endsWith('-#')
            ? (this.schemaTags.get(parentTagName) ?? this.entryTypeMap.get(parentTagName))
            : (this.entryTypeMap.get(parentTagName) ?? this.schemaTags.get(parentTagName))

      if (name.endsWith('-#')) {
        if (parentTag === undefined) {
          // A "#" at the top level is a compliance error of the schema, which loads anyway: it has no tag to take a
          // value for, so it is skipped.
          discarded.add(lc(name))
          continue
        }
        if (this.entryTypeMap.has(parentTagName!) && !this.entryTypeMap.has(lc(name))) {
          // A "#" child that a merged library file's copy of the partner adds to a partner tag an earlier schema
          // declared without one is part of that copy: the first copy is kept and they are not compared, as in
          // addEntry. A "#" child that a library adds as its own is rejected.
          const marked = [...valueAttributes.keys()].some((attribute) => attribute.name === 'inLibrary')
          if (!marked && isPartnerEntry(this.entryTypeMap.get(parentTagName!))) {
            discarded.add(lc(name))
            continue
          }
          IssueError.generateAndThrow('lazyPartneredSchemasShareTag', { tag: name.replace('-#', '/#') })
        }
        this.schemaTags.set(
          lc(name),
          new SchemaValueTag(
            entryName,
            description,
            parentTag,
            booleanAttributes,
            valueAttributes,
            unitClasses,
            valueClasses,
          ),
        )
      } else {
        this.schemaTags.set(
          lc(name),
          new SchemaTag(
            entryName,
            description,
            parentTag,
            booleanAttributes,
            valueAttributes,
            unitClasses,
            valueClasses,
          ),
        )
      }
    }
  }

  /**
   * Merge the per-schema tag map into the main tag map.
   */
  private mergeSchemaEntries(): void {
    for (const [shortTagName, newTag] of this.schemaTags) {
      this.addEntry(shortTagName, newTag)
    }
  }

  /**
   * Add a new tag while checking for duplicates.
   *
   * Override of {@link SchemaEntryParser.addEntry} to change the issue message.
   *
   * @param shortTagName - The short tag name.
   * @param newTag - The new tag object to add.
   */
  protected override addEntry(shortTagName: string, newTag: SchemaTag): void {
    const lowercaseName = lc(shortTagName)
    if (this.entryTypeMap.has(lowercaseName)) {
      const existingTag = this.entryTypeMap.get(lowercaseName)!
      if (!newTag.hasAttribute('inLibrary') && !existingTag.hasAttribute('inLibrary')) {
        // Both are the standard schema partner's tag, one of them a merged library file's copy of it: the first is
        // kept and they are not compared, since loading does not check that the copy is unchanged.
        return
      }
      if (newTag.hasAttribute('inLibrary') && !existingTag.hasAttribute('inLibrary')) {
        IssueError.generateAndThrow('lazyPartneredSchemaOverloadsStandardTag', { tag: newTag.name.replace('-#', '/#') })
      }
      if (!newTag.equivalent(existingTag)) {
        IssueError.generateAndThrow('lazyPartneredSchemasShareTag', { tag: newTag.name.replace('-#', '/#') })
      }
      addContributors(existingTag, newTag)
    } else {
      this.entryTypeMap.set(lowercaseName, newTag)
    }
  }
}
