/**
 * This module holds the classes for managing events in BIDS datasets.
 * @module parser/eventManager
 */

import type ParsedHedGroup from './parsedHedGroup'
import { BidsHedIssue } from '../bids/types/issues'
import { type BidsTsvElement } from '../bids/types/tsv'
import { generateIssue, IssueError } from '../issues/issues'
import { FilePath } from '../bids/types/file'
import { characterSets } from '../schema/characterSets'

const numericClassRule = characterSets.wordRule('numericClass')!

/**
 * The number in an onset cell, or NaN if the cell is not a number.
 *
 * An onset value is a number when, with the spaces before and after it removed, it is a valid numericClass value:
 * the whole-value rule of numericClass in character_sets.json, which accepts the numbers of the BIDS number format.
 * `0x10`, `Infinity`, `1_000`, `n/a` and an empty cell are not numbers. A value already stored as a number is a number
 * when it is finite.
 *
 * @param onset - The onset cell as written; a cell missing from a sparse column of Map input is undefined.
 * @returns The onset as a number, or NaN.
 */
export function onsetValue(onset: string | number | undefined): number {
  if (typeof onset === 'number') {
    return Number.isFinite(onset) ? onset : NaN
  }
  if (typeof onset !== 'string') {
    return NaN
  }
  const text = onset.replace(/^ +| +$/g, '')
  return numericClassRule.test(text) ? Number(text) : NaN
}

export class Event {
  /**
   * The name of the definition.
   */
  readonly onset: number

  /**
   * The parsed HED group representing the definition.
   */
  readonly defName: string

  /**
   * The short name of the tag representing this event ("Onset", "Inset", or "Offset").
   */
  readonly type: string

  /**
   * The parsed HED group representing the definition.
   */
  readonly group: ParsedHedGroup

  /**
   * The file this element belongs to (usually just the path).
   */
  readonly file: FilePath

  /**
   * The line number(s) (including the header) represented by this element.
   */
  readonly tsvLine: string

  private constructor(
    defName: string,
    eventType: string,
    onset: number,
    group: ParsedHedGroup,
    element: BidsTsvElement,
  ) {
    this.defName = defName
    this.type = eventType
    this.onset = onset
    this.group = group
    this.file = element.file
    this.tsvLine = element.tsvLine
  }

  /**
   * Create an event from a ParsedHedGroup.
   *
   * @param group - A group to extract an event from a temporal group, if it is a group.
   * @param element - The element in which this group appears.
   * @returns A tuple representing the extracted event and issues.
   */
  public static createEvent(group: ParsedHedGroup, element: BidsTsvElement): [Event | null, BidsHedIssue[]] {
    if (group.requiresDefTag.length === 0 && !group.reservedTags.has('Delay')) {
      return [null, []]
    }
    let onset = onsetValue(element.onset)
    if (!Number.isFinite(onset)) {
      return [
        null,
        [
          BidsHedIssue.fromHedIssue(
            generateIssue('temporalTagInNonTemporalContext', { string: element.hedString }),
            element.file,
            { tsvLine: element.tsvLine },
          ),
        ],
      ]
    }
    if (group.requiresDefTag.length === 0) {
      return [null, []]
    }
    onset = onset + Event.extractDelay(group)
    const eventType = group.requiresDefTag[0].schemaTag.name
    let defName: string
    if (group.defTags.length === 1) {
      defName = group.defTags[0].remainder.toLowerCase()
    } else if (group.defExpandChildren.length === 1) {
      defName = group.defExpandChildren[0].topTags[0].remainder.toLowerCase()
    } else {
      return [
        null,
        [
          BidsHedIssue.fromHedIssue(
            generateIssue('temporalWithWrongNumberDefs', { tagGroup: group.originalTag, tag: eventType }),
            element.file,
            { tsvLine: element.tsvLine },
          ),
        ],
      ]
    }
    const event = new Event(defName, eventType, onset, group, element)
    return [event, []]
  }

  /**
   * Extract the delay of a temporal group.
   *
   * @param group - The group.
   * @returns The delay in seconds, or 0 if the group has no convertible Delay.
   */
  private static extractDelay(group: ParsedHedGroup): number {
    const tags = group.reservedTags.get('Delay')
    if (tags === undefined) {
      return 0
    }
    // The delay is converted to the default unit of its unit class (seconds). A delay that cannot be
    // converted is reported by the TSV validator before events are created; here it counts as 0.
    return tags[0].valueAsDefaultUnit() ?? 0
  }
}

export class EventManager {
  static readonly TOLERANCE = 1e-7

  /**
   * Create a list of temporal events from BIDS elements.
   *
   * @param elements - The elements representing the contents of a tsv file.
   * @returns A tuple with the parsed event and any issues.
   */
  public parseEvents(elements: BidsTsvElement[]): [Event[], BidsHedIssue[]] {
    const eventList: Event[] = []
    for (const element of elements) {
      if (!element.parsedHedString) {
        continue
      }

      for (const group of element.parsedHedString.tagGroups) {
        const [event, eventIssues] = Event.createEvent(group, element)
        if (eventIssues.length > 0) {
          return [[], eventIssues]
        }
        if (event) {
          eventList.push(event)
        }
      }
    }
    eventList.sort((a, b) => a.onset - b.onset)
    return [eventList, []]
  }

  public validate(eventList: Event[]): BidsHedIssue[] {
    const currentMap = new Map<string, Event>()
    for (const event of eventList) {
      if (!currentMap.has(event.defName)) {
        if (event.type === 'Offset' || event.type === 'Inset') {
          return [
            BidsHedIssue.fromHedIssue(
              generateIssue('inactiveOnset', { tag: event.type, definition: event.defName }),
              event.file,
              { tsvLine: event.tsvLine },
            ),
          ]
        }
        currentMap.set(event.defName, event)
        continue
      }
      const issues = this._resolveConflicts(currentMap, event)
      if (issues.length > 0) {
        return issues
      }
    }
    return []
  }

  private _resolveConflicts(currentMap: Map<string, Event>, event: Event): BidsHedIssue[] {
    const currentEvent = currentMap.get(event.defName)
    if (currentEvent === undefined) {
      IssueError.generateAndThrowInternalError('currentMap is resolving a conflict with an undefined event')
    }
    // Make sure that these events are not at the same time
    if (Math.abs(currentEvent.onset - event.onset) < EventManager.TOLERANCE) {
      return [
        BidsHedIssue.fromHedIssue(
          generateIssue('simultaneousDuplicateEvents', {
            tagGroup1: event.group.originalTag,
            onset1: event.onset.toString(),
            tsvLine1: event.tsvLine,
            tagGroup2: currentEvent.group.originalTag,
            onset2: currentEvent.onset.toString(),
            tsvLine2: currentEvent.tsvLine,
          }),
          event.file,
        ),
      ]
    }

    // After an Offset, the anchor's process has ended: only a new Onset can follow (TEMPORAL_TAG_ERROR g and j).
    if (currentEvent.type === 'Offset' && event.type !== 'Onset') {
      return [
        BidsHedIssue.fromHedIssue(
          generateIssue('inactiveOnset', { tag: event.type, definition: event.defName }),
          event.file,
          { tsvLine: event.tsvLine },
        ),
      ]
    }
    currentMap.set(event.defName, event)

    return []
  }
}
