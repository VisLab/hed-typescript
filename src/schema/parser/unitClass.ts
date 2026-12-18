import { getElementName, type HedSchemaXMLCollection, type DefinitionElement, HedSchemaXMLObject } from '../xmlType'
import { addContributors, getDefinitionElements, isPartnerEntry, SchemaDefinitionEntryParser } from './schemaEntry'

import type SchemaUnitModifier from '../entries/unitModifier'
import type SchemaAttribute from '../entries/attribute'
import type SchemaEntryManager from '../entries/schemaEntryManager'
import SchemaUnitClass from '../entries/unitClass'
import SchemaUnit from '../entries/unit'
import type SchemaEntry from '../entries/schemaEntry'
import { UNIT_CLASS_NAMES } from '../knownNames'

import { IssueError } from '../../issues/issues'

export default class UnitClassParser extends SchemaDefinitionEntryParser<SchemaUnitClass> {
  private readonly unitModifiers: SchemaEntryManager<SchemaUnitModifier>
  /**
   * The units of each unit class, keyed by lower-cased unit class name and then by unit name.
   */
  private unitClassesUnits: Map<string, Map<string, SchemaUnit>>
  private unitClassUnits: Map<string, SchemaUnit>
  /**
   * The unit classes that list each unit in the schemas of the group parsed so far.
   */
  private unitClassesOfUnit: Map<string, Set<string>>

  /**
   * Unit class names are case-insensitive (HED specification 3.1.5).
   */
  protected override get caseInsensitiveNames(): boolean {
    return true
  }

  protected override get codeSpellings(): readonly string[] {
    return UNIT_CLASS_NAMES
  }

  public constructor(
    xmlCollection: HedSchemaXMLCollection,
    attributes: SchemaEntryManager<SchemaAttribute>,
    unitModifiers: SchemaEntryManager<SchemaUnitModifier>,
  ) {
    super(xmlCollection, attributes)
    this.unitModifiers = unitModifiers
  }

  protected override _preprocessSchemas(schemaXml: HedSchemaXMLCollection) {
    this.unitClassesUnits = new Map<string, Map<string, SchemaUnit>>()
    this.unitClassesOfUnit = new Map<string, Set<string>>()
    for (const schema of schemaXml) {
      this.parseUnits(schema)
    }
  }

  protected override _getDefinitions(schemaXml: HedSchemaXMLObject): DefinitionElement[] {
    return getDefinitionElements(schemaXml.HED, 'unitClass')
  }

  protected override _buildEntry(
    name: string,
    description: string | undefined,
    booleanAttributes: Set<SchemaAttribute>,
    valueAttributes: Map<SchemaAttribute, string[]>,
  ): SchemaUnitClass {
    return new SchemaUnitClass(
      name,
      description,
      booleanAttributes,
      valueAttributes,
      this.unitClassesUnits.get(name.toLowerCase()) ?? new Map<string, SchemaUnit>(),
    )
  }

  /**
   * A unit class named only to add units to the partner's unit class of that name: no description, no attributes.
   */
  protected override _extendsPartnerEntry(
    description: string | undefined,
    booleanAttributes: Set<SchemaAttribute>,
    valueAttributes: Map<SchemaAttribute, string[]>,
  ): boolean {
    return !description && booleanAttributes.size === 0 && valueAttributes.size === 0
  }

  private parseUnits(schemaXml: HedSchemaXMLObject): void {
    // The unit classes of each unit in this schema, compared with those of the earlier schemas of the group below.
    const classesOfUnitsHere = new Map<string, Set<string>>()
    // A unit class declared twice in one schema is a compliance error of that schema, which loads anyway (specification
    // 3.1.2.4); as in _parseAttributeElements, only its first declaration is kept, units included.
    // Unit class names are case-insensitive (specification 3.1.5), so the units are kept by lower-cased class name.
    const unitClassesHere = new Set<string>()
    for (const element of getDefinitionElements(schemaXml.HED, 'unitClass')) {
      const elementName = getElementName(element)
      const classKey = elementName.toLowerCase()
      if (unitClassesHere.has(classKey)) {
        continue
      }
      unitClassesHere.add(classKey)
      this.unitClassUnits = this.unitClassesUnits.get(classKey) ?? new Map<string, SchemaUnit>()
      if (element.unit === undefined) {
        continue
      }
      const [unitBooleanAttributeDefinitions, unitValueAttributeDefinitions, unitValueDescriptions] =
        this._parseAttributeElements(element.unit, getElementName)
      this._addInLibrary(schemaXml, unitValueAttributeDefinitions, (name) =>
        isPartnerEntry(this.unitClassUnits.get(name)),
      )
      for (const [name, valueAttributes] of unitValueAttributeDefinitions) {
        const booleanAttributes = unitBooleanAttributeDefinitions.get(name) ?? new Set<SchemaAttribute>()
        const description = unitValueDescriptions.get(name)
        this.checkUnitClass(name, elementName)
        const existing = this.unitClassUnits.get(name)
        if (schemaXml.HED.$.unmerged === true && existing !== undefined && !existing.hasAttribute('inLibrary')) {
          // A unit of the standard partner (specification 7.4.1); such a library cannot be loaded (3.1.2.4).
          IssueError.generateAndThrow('lazyPartneredSchemaOverloadsStandardEntry', { entryName: name })
        }
        this.addUnit(name, new SchemaUnit(name, description, booleanAttributes, valueAttributes, this.unitModifiers))
        classesOfUnitsHere.set(name, (classesOfUnitsHere.get(name) ?? new Set<string>()).add(elementName))
      }
      this.unitClassesUnits.set(classKey, this.unitClassUnits)
    }
    for (const [name, classes] of classesOfUnitsHere) {
      this.unitClassesOfUnit.set(name, (this.unitClassesOfUnit.get(name) ?? new Set<string>()).union(classes))
    }
  }

  /**
   * Check that a unit an earlier schema of the group declared is in the same unit class here.
   *
   * @remarks
   * The unit class is the parent of a unit, and an element shared by two schemas of a namespace group must have the same
   * ancestor path in each (specification 3.1.2.4). A unit listed in two unit classes of one schema is a compliance
   * error of that schema, which loads anyway, so only the earlier schemas are compared.
   *
   * @param unitName - The unit name.
   * @param unitClassName - The name of the unit class that lists it in this schema.
   */
  private checkUnitClass(unitName: string, unitClassName: string): void {
    const earlierClasses = this.unitClassesOfUnit.get(unitName)
    // Unit class names are case-insensitive (specification 3.1.5).
    const sameClass = (name: string): boolean => name.toLowerCase() === unitClassName.toLowerCase()
    if (earlierClasses !== undefined && ![...earlierClasses].some(sameClass)) {
      IssueError.generateAndThrow('lazyPartneredSchemasShareUnitInDifferentUnitClasses', {
        unit: unitName,
        unitClass: [...earlierClasses].join('", "'),
        otherUnitClass: unitClassName,
      })
    }
  }

  /**
   * Add a new unit while checking for duplicates.
   *
   * @remarks
   * As for other elements, two copies of a unit of the standard schema partner are not compared (the first is kept),
   * and a unit that several libraries declare equivalently names each of them in inLibrary.
   *
   * @param newUnitName - The unit name.
   * @param newUnit - The new unit object to add.
   */
  private addUnit(newUnitName: string, newUnit: SchemaUnit): void {
    const existingUnit = this.unitClassUnits.get(newUnitName)
    if (existingUnit !== undefined) {
      if (isPartnerEntry(newUnit) && isPartnerEntry(existingUnit)) {
        return
      }
      if (!newUnit.equivalent(existingUnit)) {
        IssueError.generateAndThrow('lazyPartneredSchemasShareEntry', { entryName: newUnitName })
      }
      addContributors(existingUnit, newUnit)
    } else {
      this.unitClassUnits.set(newUnitName, newUnit)
    }
  }

  /**
   * The unit classes and their units.
   *
   * @returns The parsed unit classes and units.
   */
  protected override *_entriesWithContributors(): Iterable<SchemaEntry> {
    yield* this.entryTypeMap.values()
    for (const units of this.unitClassesUnits.values()) {
      yield* units.values()
    }
  }
}
