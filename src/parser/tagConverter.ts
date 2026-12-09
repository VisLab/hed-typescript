/**
 * This module holds the classes for converting a tag specification into a schema-based tag object.
 * @module parser/tagConverter
 */

import { ReservedChecker } from './reservedChecker'
import { type TagSpec } from './tokenizer'
import { IssueError } from '../issues/issues'
import { type HedSchemas } from '../schema/containers'
import type SchemaEntryManager from '../schema/entries/schemaEntryManager'
import type SchemaTag from '../schema/entries/tag'
import { getTagSlashIndices } from '../utils/hedStrings'

/**
 * Converter from a tag specification to a schema-based tag object.
 */
export default class TagConverter {
  /**
   * A parsed tag token.
   */
  private readonly tagSpec: TagSpec

  /**
   * The tag string to convert.
   */
  private readonly tagString: string

  /**
   * The tag string split by slashes.
   */
  private readonly tagLevels: string[]

  /**
   * The indices of the tag string's slashes.
   */
  readonly tagSlashes: number[]

  /**
   * A HED schema collection.
   */
  private readonly hedSchemas: HedSchemas

  /**
   * The entry manager for the tags in the active schema.
   */
  private readonly tagMapping: SchemaEntryManager<SchemaTag> | undefined

  /**
   * The converted tag in the schema.
   */
  private schemaTag: SchemaTag

  /**
   * The remainder (e.g. value, extension) of the tag string.
   */
  private remainder: string

  /**
   * The special tag checker.
   */
  private readonly special: ReservedChecker

  /**
   * Constructor.
   *
   * @param tagSpec - The tag specification to convert.
   * @param hedSchemas - The HED schema collection.
   */
  public constructor(tagSpec: TagSpec, hedSchemas: HedSchemas) {
    this.hedSchemas = hedSchemas
    this.tagMapping = hedSchemas.getSchema(tagSpec.library)?.entries.tags
    this.tagSpec = tagSpec
    this.tagString = tagSpec.tag
    this.tagLevels = this.tagString.split('/')
    this.tagSlashes = getTagSlashIndices(this.tagString)
    this.remainder = ''
    this.special = ReservedChecker.getInstance()
  }

  /**
   * Retrieve the {@link SchemaTag} object for a tag specification.
   *
   * @returns The schema's corresponding tag object and the remainder of the tag string.
   * @throws {IssueError} If tag conversion fails.
   */
  public convert(): [SchemaTag, string] {
    let parentTag = undefined
    for (let tagLevelIndex = 0; tagLevelIndex < this.tagLevels.length; tagLevelIndex++) {
      if (parentTag?.valueTag) {
        // It is a value tag
        this._checkSlashBlanks(this._lastPathSlash(parentTag, tagLevelIndex))
        this._setSchemaTag(parentTag.valueTag, tagLevelIndex)
        return [this.schemaTag, this.remainder]
      }
      const childTag = this._validateChildTag(parentTag, tagLevelIndex)
      if (childTag === undefined) {
        // It is an extended tag and the rest is undefined
        this._setSchemaTag(parentTag, tagLevelIndex)
      }
      parentTag = childTag
    }
    this._checkSlashBlanks(Infinity) // No value: every slash is in the tag path.
    this._setSchemaTag(parentTag, this.tagLevels.length + 1) // Fix the ending
    return [this.schemaTag, this.remainder]
  }

  /**
   * Find the last slash of the tag path of a value tag.
   *
   * That is the slash that begins the value, or, for Definition, Def and Def-expand, the slash before the second part
   * of the value (specification 3.2.2).
   *
   * @param parentTag - The schema tag that takes the value.
   * @param valueLevelIndex - The index of the level where the value begins.
   * @returns The index of the slash in the tag string.
   */
  private _lastPathSlash(parentTag: SchemaTag, valueLevelIndex: number): number {
    if (this.special.twoPartValueTags.has(parentTag.name) && valueLevelIndex < this.tagSlashes.length) {
      return this.tagSlashes[valueLevelIndex]
    }
    return this.tagSlashes[valueLevelIndex - 1]
  }

  /**
   * Report a blank next to a slash of the tag path (specification 3.2.2, TAG_INVALID b).
   *
   * The tokenizer records every blank next to a slash. One next to a slash of the tag path, including the slash that
   * begins the value, is TAG_INVALID; one next to a slash inside the value is part of the value and is left to the
   * value rules. A tag that does not match the schema has no value, so every slash counts as the tag path, and the
   * blank is reported before the reason the tag does not match.
   *
   * @param lastPathSlash - The index of the last slash of the tag path, or Infinity if every slash is in it.
   * @throws {IssueError} If a blank is next to a slash of the tag path.
   */
  private _checkSlashBlanks(lastPathSlash: number): void {
    const blank = (this.tagSpec.slashBlanks ?? []).find((slashBlank) => slashBlank.slash <= lastPathSlash)
    if (blank !== undefined) {
      IssueError.generateAndThrow('extraBlank', { index: blank.index, string: blank.string, msg: blank.msg })
    }
  }

  private _validateChildTag(parentTag: SchemaTag | undefined, tagLevelIndex: number): SchemaTag | undefined {
    const childTag = this._getSchemaTag(tagLevelIndex)
    if (childTag === undefined || (tagLevelIndex > 0 && childTag.parent !== parentTag)) {
      // The tag path does not match the schema from here on, so no value follows.
      this._checkSlashBlanks(Infinity)
    }
    if (childTag === undefined) {
      // This is an extended tag
      if (tagLevelIndex === 0) {
        // Top level tags can't be extensions
        IssueError.generateAndThrow('invalidTag', {
          tag: this.tagString,
          msg: 'Tag extensions must have a parent in the HED schema.',
        })
      }
      // A reserved tag that takes no value is not extended, even by "#" (TAG_EXTENSION_INVALID c); any other "#"
      // here stands where its parent has no placeholder child (PLACEHOLDER_INVALID d).
      if (parentTag !== undefined && this.special.noExtensionTags.has(parentTag.name)) {
        this._throwExtensionNotAllowed(parentTag, tagLevelIndex)
      }
      this._checkPlaceholder(tagLevelIndex)
      if (parentTag !== undefined && !parentTag.hasAttribute('extensionAllowed')) {
        this._throwExtensionNotAllowed(parentTag, tagLevelIndex)
      }
      this._checkExtensions(tagLevelIndex)
      return childTag
    }

    if (tagLevelIndex > 0 && (childTag.parent === undefined || childTag.parent !== parentTag)) {
      IssueError.generateAndThrow('invalidParentNode', {
        tag: this.tagLevels[tagLevelIndex],
        parentTag: this.tagLevels.slice(0, tagLevelIndex).join('/'),
        msg: `The parent tag "${parentTag?.name}" does not match the expected parent "${childTag.parent?.name}" in the schema.`,
      })
    }

    return childTag
  }

  /**
   * Report an extension of a tag that does not allow one.
   *
   * @param parentTag - The schema tag being extended.
   * @param tagLevelIndex - The index of the extension level.
   * @throws {IssueError} Always.
   */
  private _throwExtensionNotAllowed(parentTag: SchemaTag, tagLevelIndex: number): never {
    IssueError.generateAndThrow('invalidExtension', {
      tag: this.tagLevels[tagLevelIndex],
      parentTag: this.tagLevels.slice(0, tagLevelIndex).join('/'),
      msg: `The tag "${this.tagLevels[tagLevelIndex]}" is an extension, but the parent tag "${parentTag.name}" does not allow extensions.`,
    })
  }

  /**
   * Check the levels of an extension.
   *
   * @param tagLevelIndex - The index of the first extension level.
   * @throws {IssueError} If a level is a schema tag, a placeholder, not in the name class, or has no letter.
   */
  private _checkExtensions(tagLevelIndex: number): void {
    // A non-tag has been detected --- from here on must be non-tags.
    this._checkNameClass(tagLevelIndex) // This is an extension
    for (let index = tagLevelIndex + 1; index < this.tagLevels.length; index++) {
      const child = this._getSchemaTag(index)
      if (child !== undefined) {
        // A schema tag showed up after a non-schema tag
        IssueError.generateAndThrow('invalidParentNode', {
          tag: child.name,
          parentTag: this.tagLevels.slice(0, index).join('/'),
          msg: `The tag "${child.name}" is a schema tag, but it appears after an extension tag "${this.tagLevels[tagLevelIndex]}".`,
        })
      }
      this._checkPlaceholder(index)
      this._checkNameClass(index)
    }
  }

  /**
   * Check that a level of an extension is not a "#" placeholder.
   *
   * A "#" after an extension term (Item/Blech/#) or in place of one (Item/#) has no placeholder child to stand for,
   * so it is PLACEHOLDER_INVALID in every context (specification 3.2.5 rule 5).
   *
   * @param index - The index of the level.
   * @throws {IssueError} If the level is a placeholder.
   */
  private _checkPlaceholder(index: number): void {
    if (this.tagLevels[index] === '#') {
      IssueError.generateAndThrow('invalidPlaceholder', { tag: this.tagString })
    }
  }

  private _getSchemaTag(tagLevelIndex: number): SchemaTag | undefined {
    const tagLevel = this.tagLevels[tagLevelIndex].toLowerCase()
    if (tagLevel.includes('#')) {
      // No schema tag has a "#" in its name. The schema's value nodes are stored under names such as "label-#",
      // which are internal and are not tag names in an annotation.
      return undefined
    }
    return this.tagMapping?.getEntry(tagLevel)
  }

  private _setSchemaTag(schemaTag: SchemaTag | undefined, remainderStartLevelIndex: number): void {
    if (this.schemaTag !== undefined || schemaTag === undefined) {
      return
    }
    this.schemaTag = schemaTag
    this.remainder = this.tagLevels.slice(remainderStartLevelIndex).join('/')
    if (this.schemaTag?.hasAttribute('requireChild') && !this.remainder) {
      IssueError.generateAndThrow('childRequired', {
        tag: this.tagString,
        msg: `The tag "${this.schemaTag?.name}" requires a child tag, but none was provided.`,
      })
    }
    // Delay and Duration lack requireChild before HED 8.3.0; the reserved-tag file requires their value.
    if (this.special.requireValueTags.has(this.schemaTag?.name) && !this.remainder) {
      IssueError.generateAndThrow('valueRequired', { tag: this.tagString })
    }
  }

  /**
   * Check that a level of the tag string is in the name class and contains a letter.
   *
   * A letter is A-Z or a-z, or any Unicode letter when the schema's name class allows non-ASCII characters
   * (standard schema 8.3.0 and later). A term without one (3, 1-2, an Arabic-Indic digit) reads as a value
   * (specification 3.2.5 rule 6). The letter test is the Unicode one for every schema: a name class without
   * non-ASCII characters has already rejected them, so only ASCII letters can count there.
   *
   * @param index - The index of the level.
   * @throws {IssueError} If the level is not in the name class or has no letter.
   */
  private _checkNameClass(index: number): void {
    // Check whether the tagLevel is a valid name class
    const tagLevel = this.tagLevels[index]
    const valueClasses = this.hedSchemas.getSchema(this.tagSpec.library)?.entries.valueClasses
    const nameClass = valueClasses?.getEntry('nameClass')
    if (!nameClass?.validateValue(tagLevel)) {
      IssueError.generateAndThrow('invalidExtension', {
        tag: tagLevel,
        parentTag: this.tagLevels.slice(0, index).join('/'),
        msg: `The tag extension "${tagLevel}" is not in the HED name class, so it cannot be used as a tag extension.`,
      })
    }
    if (!/\p{L}/u.test(tagLevel)) {
      IssueError.generateAndThrow('invalidExtension', {
        tag: tagLevel,
        parentTag: this.tagLevels.slice(0, index).join('/'),
        msg: `The tag extension "${tagLevel}" contains no letter, so it reads as a value and cannot be used as a tag extension.`,
      })
    }
  }
}
