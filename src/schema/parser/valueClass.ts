import semver from 'semver'

import { getDefinitionElements, SchemaDefinitionEntryParser } from './schemaEntry'
import type { DefinitionElement, HedSchemaXMLCollection, HedSchemaXMLObject } from '../xmlType'

import { characterSets } from '../characterSets'
import type SchemaEntryManager from '../entries/schemaEntryManager'
import type SchemaAttribute from '../entries/attribute'
import SchemaValueClass from '../entries/valueClass'
import { VALUE_CLASS_NAMES } from '../knownNames'

export default class ValueClassParser extends SchemaDefinitionEntryParser<SchemaValueClass> {
  /**
   * Value class names are case-insensitive (HED specification 3.1.5).
   */
  protected override get caseInsensitiveNames(): boolean {
    return true
  }

  protected override get codeSpellings(): readonly string[] {
    return VALUE_CLASS_NAMES
  }

  public constructor(xmlCollection: HedSchemaXMLCollection, attributes: SchemaEntryManager<SchemaAttribute>) {
    super(xmlCollection, attributes)
  }

  protected override _getDefinitions(schemaXml: HedSchemaXMLObject): DefinitionElement[] {
    return getDefinitionElements(schemaXml.HED, 'valueClass')
  }

  protected override _buildEntry(
    name: string,
    description: string | undefined,
    booleanAttributes: Set<SchemaAttribute>,
    valueAttributes: Map<SchemaAttribute, string[]>,
  ): SchemaValueClass {
    const allowedNames = this._allowedNames(name, valueAttributes)
    return new SchemaValueClass(name, description, booleanAttributes, valueAttributes, allowedNames)
  }

  /**
   * The character set names that define the characters of a value class (character_sets.json).
   *
   * From standard schema 8.5.0, and in libraries partnered with 8.5.0 or later, the class's own allowedCharacter
   * declaration defines it, provided every name is a set, an alias, or a single character. Before that the
   * file's value_class_defaults for the standard version define the standard classes, because their released
   * declarations are incomplete. A class the file has no defaults for (a library's own class) always follows its
   * declaration. This is hed-python's CharRexValidator.allowed_names, with one difference: a declaration with an
   * unknown name is a compliance fault, and the schema is never refused for one. A standard class then keeps its
   * defaults; a class with no defaults takes the textClass characters of the standard version instead of no
   * constraint, as does a class with no usable declaration at all.
   *
   * @param name - The value class name.
   * @param valueAttributes - The class's value attributes.
   * @returns The names.
   */
  private _allowedNames(name: string, valueAttributes: Map<SchemaAttribute, string[]>): string[] {
    const standardVersion = this.xmlCollection.standardVersion || null
    const declarationWins = standardVersion !== null && !semver.lt(standardVersion, characterSets.declarationWinsFrom)
    const defaults = characterSets.defaultsFor(name, standardVersion)
    const allowedCharacter = this.attributes.getEntry('allowedCharacter')
    const declaredValues = allowedCharacter === undefined ? [] : (valueAttributes.get(allowedCharacter) ?? [])
    const declared = characterSets.declaredNames(declaredValues)
    if (declared.length > 0 && (declarationWins || defaults.length === 0)) {
      if (declared.every((declaredName) => characterSets.isKnownName(declaredName))) {
        return declared
      }
    }
    return defaults.length > 0 ? defaults : characterSets.defaultsFor('textClass', standardVersion)
  }
}
