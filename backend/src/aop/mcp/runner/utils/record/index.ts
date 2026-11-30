import type { McpResourceReadResult, McpToolCallResult } from 'aop/mcp/client/types';

import { REFUSAL_CONTENT, TOOL_FAILURE_CONTENT } from '../../constants';

import type { PromptSelection } from '../../types';

import { isObject } from 'utils';

/**
 * Joins the non-empty `text` fields from tool content or resource contents.
 *
 * @param parts Content parts. Omitted when the result has none
 * @returns The joined text, or an empty string
 */
const textFromParts = (parts: Array<{ text?: string }> | undefined): string =>
    (parts ?? [])
        .map(part => part.text)
        .filter((text): text is string => typeof text === 'string' && text.length > 0)
        .join('\n');

/**
 * Reads `structuredContent` when it is a record of named fields.
 *
 * @param result Tool or resource result
 * @returns The record, or undefined when it is absent or not an object
 */
const structuredRecord = (result: unknown): Record<string, unknown> | undefined => {
    if (!isObject(result) || !isObject(result.structuredContent)) {
        return undefined;
    }

    return result.structuredContent;
};

/**
 * Parses text that is one JSON object.
 *
 * @param text Tool or resource text
 * @returns The object, or undefined when the text is not a JSON object
 */
const recordFromText = (text: string): Record<string, unknown> | undefined => {
    try {
        const parsed: unknown = JSON.parse(text);

        return isObject(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
};

/**
 * Whether a field value fits on one `field: value` line.
 *
 * @param value One field value
 * @returns True for a string, number, boolean, or null
 */
const isScalar = (value: unknown): value is string | number | boolean | null =>
    value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

/**
 * Writes a record as `field: value` lines when every value is a scalar, and as JSON otherwise.
 * Nested values stay JSON so each name and each value is still present.
 *
 * @param record Named fields from a tool or resource result
 * @returns The text placed in the prompt
 */
const expressRecord = (record: Record<string, unknown>): string => {
    const entries = Object.entries(record);
    const fieldName = /^[A-Za-z_][A-Za-z0-9_]*$/;
    const flat =
        entries.length > 0 &&
        entries.every(
            ([key, value]) =>
                fieldName.test(key) &&
                isScalar(value) &&
                (typeof value !== 'string' || (!value.includes('\n') && value === value.trim()))
        );

    if (!flat) {
        return JSON.stringify(record);
    }

    return entries.map(([key, value]) => `${key}: ${value === null ? 'null' : String(value)}`).join('\n');
};

/**
 * Record text for the prompt. A sentence around the record is left out.
 *
 * @param result Tool or resource result
 * @param parts Content parts that may hold JSON text
 * @returns The record as JSON or a field list, or undefined when the result is not a record
 */
const recordContent = (result: unknown, parts: Array<{ text?: string }> | undefined): string | undefined => {
    const structured = structuredRecord(result);

    if (structured) {
        return expressRecord(structured);
    }

    const text = textFromParts(parts);
    const record = text ? recordFromText(text) : undefined;

    return record ? expressRecord(record) : undefined;
};

/**
 * Text stored on a tool message. The model sees this on the next step.
 * A record of named fields is JSON or a field list. Other text is unchanged.
 *
 * @param result Tool result from the MCP server
 * @param failed Whether the tool reported `isError`
 * @returns The message content
 */
const toolMessageContent = (result: McpToolCallResult, failed: boolean): string => {
    const record = recordContent(result, result.content);

    if (record) {
        return record;
    }

    const text = textFromParts(result.content);

    if (text) {
        return text;
    }

    if (failed) {
        return TOOL_FAILURE_CONTENT;
    }

    return JSON.stringify(result.content ?? []);
};

/**
 * Text stored on a resource message.
 * A record of named fields is JSON or a field list. Other text is unchanged.
 *
 * @param result Resource read result
 * @returns The message content
 */
const resourceMessageContent = (result: McpResourceReadResult): string => {
    const record = recordContent(result, result.contents);

    if (record) {
        return record;
    }

    const text = textFromParts(result.contents);

    if (text) {
        return text;
    }

    return JSON.stringify(result.contents);
};

/**
 * Sentence appended when the user refuses the pending tool or resource.
 *
 * @param kind Tool or resource
 * @returns The refusal sentence
 */
const refusalContent = (kind: PromptSelection['kind']): string => REFUSAL_CONTENT[kind];

export { refusalContent, resourceMessageContent, toolMessageContent };
