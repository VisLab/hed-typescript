/**
 * A generic schema entry.
 */
export default class SchemaEntry {
  /**
   * The name of this schema entry.
   */
  private readonly _name: string

  /**
   * The description of this schema entry.
   */
  private readonly _description: string | undefined

  constructor(name: string, description: string | undefined) {
    this._name = name
    this._description = description
  }

  /**
   * The name of this schema entry.
   */
  public get name(): string {
    return this._name
  }

  /**
   * The description of this schema entry.
   */
  public get description(): string | undefined {
    return this._description
  }

  /**
   * Determine if this schema entry is equivalent to another schema entry.
   *
   * @remarks
   *
   * Schema entries are deemed equivalent if they have the same name and description. Names are compared without
   * regard to case, except for units and unit modifiers (HED specification 3.1.5): names that differ only in
   * capitalization are one name.
   *
   * @param other - A schema entry to compare with this one.
   * @returns Whether the other entry is equivalent to this schema entry.
   */
  public equivalent(other: unknown): boolean {
    if (!(other instanceof SchemaEntry)) {
      return false
    }
    const sameName = this.caseSensitiveName
      ? this.name === other.name
      : this.name.toLowerCase() === other.name.toLowerCase()
    return sameName && this.description === other.description
  }

  /**
   * Whether the names of this kind of entry are case-sensitive (HED specification 3.1.5).
   *
   * @returns True for units and unit modifiers; false for tags, unit classes, value classes, schema attributes and
   *     schema properties.
   */
  protected get caseSensitiveName(): boolean {
    return false
  }

  /**
   * Comparator to sort schema entries by their names.
   *
   * @param a - The first entry.
   * @param b - The second entry.
   * @returns The result of calling {@link String.localeCompare} on the two entries' names.
   */
  public static sortByName(this: void, a: SchemaEntry, b: SchemaEntry): number {
    return a.name.localeCompare(b.name)
  }

  /**
   * Whether this schema entry has this attribute (by name).
   *
   * This method is a stub to be overridden in {@link SchemaEntryWithAttributes}.
   *
   * @param attributeName - The attribute to check for.
   * @returns Whether this schema entry has this attribute.
   */

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public hasBooleanAttribute(attributeName: string): boolean {
    return false
  }
}
