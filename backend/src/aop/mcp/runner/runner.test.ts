import type {
    AppendOpenTurnPayload,
    AppendTurnPayload,
    Conversation,
    ConversationTurn,
} from 'aop/db/mongo/repository/conversations/types';
import { eventSchemas } from 'aop/emitter/schemas';
import type { EmitterEventMap, EventType } from 'aop/emitter/types';
import { BusinessLogicException, ExternalServiceException, ResourceNotFoundException } from 'aop/exceptions';
import type { McpResourceReadResult, McpToolCallResult } from 'aop/mcp/client/types';
import type { ModelList, ModelMessage, ModelStep } from 'aop/mcp/gateway/types';
import { parseSchema } from 'lib/validation';

import { ErrorMessage } from 'shared/enums/error-messages';

import type { PromptSelection } from './types';
import type { ZodType, ZodTypeDef } from 'zod';

import { createPromptRunner } from './index';

const userId = 'user-1';
const otherUserId = 'user-2';
const conversationId = 'conversation-1';
const startedAt = '2026-04-01T00:00:00.000Z';

/**
 * Gives the step loop, which is deferred with setImmediate, time to park or finish.
 */
const drain = async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
        await new Promise<void>(resolve => {
            setImmediate(resolve);
        });
    }
};

/**
 * The error `fetch` throws when an abort signal fires.
 * Stop is recognized by `name`, not by the message.
 *
 * @returns An `AbortError`
 */
const abortError = (): Error => Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });

/**
 * One tool on the MCP list.
 *
 * @param name Tool name
 * @param domain Tool domain
 * @param inputSchema Argument schema. Omitted means the tool takes no arguments
 * @returns The list item
 */
const tool = (name: string, domain: string, inputSchema?: Record<string, unknown>): ModelList['tools'][number] => ({
    name,
    domain,
    description: undefined,
    inputSchema,
    annotations: undefined,
});

/**
 * One concrete resource on the MCP list. Its function takes no arguments.
 *
 * @param name Resource name
 * @param domain Resource domain
 * @param uri Resource URI
 * @returns The list item
 */
const resource = (name: string, domain: string, uri: string): ModelList['resources'][number] => ({
    name,
    domain,
    uri,
    description: undefined,
    mimeType: undefined,
});

/**
 * One resource template on the MCP list. Its function takes the URI template variables.
 *
 * @param name Template name
 * @param domain Template domain
 * @param uriTemplate URI template the arguments fill
 * @returns The list item
 */
const template = (name: string, domain: string, uriTemplate: string): ModelList['templates'][number] => ({
    name,
    domain,
    uriTemplate,
    description: undefined,
    mimeType: undefined,
});

/**
 * A model step that selects one tool or resource and fills its arguments.
 *
 * @param name Item name
 * @param domain Item domain
 * @param kind `tool` or `resource`. A resource template is `resource`
 * @param args Arguments for that step. Empty when omitted
 * @returns The step
 */
const selection = (
    name: string,
    domain: string,
    kind: PromptSelection['kind'],
    args: Record<string, unknown> = {}
): ModelStep => ({
    type: 'selection',
    domain,
    name,
    kind,
    arguments: args,
});

/**
 * A model step that writes the answer and does not select a tool or resource.
 *
 * @param content Answer text
 * @returns The step
 */
const answer = (content: string): ModelStep => ({ type: 'answer', content });

type HarnessOptions = {
    turns?: ConversationTurn[];
    list?: ModelList;
    pauseTools?: boolean;
    pauseSave?: boolean;
    finishedPromptLimit?: number;
    saveError?: Error;
};

/**
 * A runner whose model, MCP server, and conversation store are in memory.
 * Each `step` consumes one scripted result, or parks until stop aborts it.
 *
 * @param options Finished turns, the MCP list, and whether tool calls wait for stop
 * @returns The runner and the events, calls, and saves it recorded
 */
const createHarness = (options: HarnessOptions = {}) => {
    const events: EmitterEventMap[EventType][] = [];
    const bufferedPromptEvents: EmitterEventMap[EventType][] = [];
    const replayTypes = new Set(['selecting', 'permission', 'call', 'answering', 'saving']);
    const steps: Array<ModelStep | Error> = [];
    const seenMessages: ModelMessage[][] = [];
    const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const resourceReads: string[] = [];
    const opened: AppendOpenTurnPayload[] = [];
    const completed: AppendTurnPayload[] = [];
    const list = options.list ?? { tools: [], resources: [], templates: [] };
    let saveError = options.saveError;
    const pauseSave = options.pauseSave ?? false;
    const saveResolvers: Array<() => void> = [];
    let ids = 0;
    let toolResult: McpToolCallResult = { content: [{ type: 'text', text: 'tool text' }] };
    let resourceResult: McpResourceReadResult = { contents: [{ uri: 'whatsapp://inbox', text: 'resource text' }] };
    let listFailure: Error | undefined;
    let toolFailure: Error | undefined;
    // The parameter name is the resolver's argument, not a value binding.
    // eslint-disable-next-line no-unused-vars
    const resolvers: Array<(result: McpToolCallResult) => void> = [];

    const emit = (event: EmitterEventMap[EventType]) => {
        const schema = eventSchemas[event.type] as unknown as ZodType<EmitterEventMap[EventType], ZodTypeDef, unknown>;
        const parsed = parseSchema(schema, event);

        if (!parsed.success) {
            throw new Error(`Invalid ${event.type} event: ${JSON.stringify(parsed.issues)}`);
        }

        events.push(parsed.data);

        if (replayTypes.has(parsed.data.type)) {
            bufferedPromptEvents.push(parsed.data);
        }
    };

    const clearPromptEvents = (promptId: string) => {
        for (let index = bufferedPromptEvents.length - 1; index >= 0; index -= 1) {
            const stored = bufferedPromptEvents[index];

            if (stored && 'promptId' in stored && stored.promptId === promptId) {
                bufferedPromptEvents.splice(index, 1);
            }
        }
    };

    const client = {
        listTools: async () => {
            if (listFailure) {
                throw listFailure;
            }

            return list.tools;
        },
        listResources: async () => list.resources,
        listResourceTemplates: async () => list.templates,
        callTool: (name: string, args: Record<string, unknown>, signal: AbortSignal) =>
            new Promise<McpToolCallResult>((resolve, reject) => {
                toolCalls.push({ name, args: { ...args } });

                if (signal.aborted) {
                    reject(abortError());

                    return;
                }

                if (toolFailure) {
                    reject(toolFailure);

                    return;
                }

                if (!options.pauseTools) {
                    resolve(toolResult);

                    return;
                }

                signal.addEventListener('abort', () => reject(abortError()), { once: true });
                resolvers.push(resolve);
            }),
        readResource: async (uri: string) => {
            resourceReads.push(uri);

            return resourceResult;
        },
        resolveResourceUri: (domain: string, name: string) => {
            const match = list.resources.find(item => item.domain === domain && item.name === name);

            if (!match) {
                throw new ResourceNotFoundException(ErrorMessage.MCP_RESOURCE_URI_NOT_FOUND);
            }

            return match.uri;
        },
    };

    const gateway = {
        step: (messages: ModelMessage[], _list: ModelList, signal: AbortSignal) =>
            new Promise<ModelStep>((resolve, reject) => {
                seenMessages.push(messages.map(message => ({ ...message })));

                if (signal.aborted) {
                    reject(abortError());

                    return;
                }

                const next = steps.shift();

                if (!next) {
                    signal.addEventListener('abort', () => reject(abortError()), { once: true });

                    return;
                }

                if (next instanceof Error) {
                    reject(next);

                    return;
                }

                resolve(next);
            }),
    };

    const turns = options.turns ?? [];
    const conversation: Conversation = {
        id: conversationId,
        userId,
        turns: turns.map(turn => ({ ...turn })),
    };

    const removedOpenTurns: string[] = [];

    const snapshot = (): Conversation => ({
        ...conversation,
        turns: conversation.turns.map(turn => ({ ...turn })),
    });

    const conversations = {
        getByIdForUser: async (id: string, ownerId: string) => {
            if (id !== conversationId || ownerId !== userId) {
                throw new ResourceNotFoundException(ErrorMessage.CONVERSATION_NOT_FOUND);
            }

            return snapshot();
        },
        appendOpenTurn: async (payload: AppendOpenTurnPayload) => {
            if (conversation.turns.some(turn => !turn.finishedAt)) {
                return null;
            }

            opened.push(payload);
            conversation.turns = [
                ...conversation.turns,
                { ...payload.turn, domains: [], list: { tools: [], resources: [] }, events: [] },
            ];

            return snapshot();
        },
        completeTurn: (payload: AppendTurnPayload) =>
            new Promise<Conversation>((resolve, reject) => {
                if (saveError) {
                    reject(saveError);

                    return;
                }

                const finish = () => {
                    const index = conversation.turns.findIndex(
                        turn => turn.turnId === payload.turn.turnId && !turn.finishedAt
                    );

                    if (index === -1) {
                        reject(new ResourceNotFoundException(ErrorMessage.CONVERSATION_NOT_FOUND));

                        return;
                    }

                    completed.push(payload);
                    conversation.turns[index] = payload.turn;
                    resolve(snapshot());
                };

                if (!pauseSave) {
                    finish();

                    return;
                }

                saveResolvers.push(finish);
            }),
        removeOpenTurn: async (payload: { id: string; userId: string; turnId: string }) => {
            removedOpenTurns.push(payload.turnId);
            conversation.turns = conversation.turns.filter(turn => turn.turnId !== payload.turnId || turn.finishedAt);
        },
    };

    const runner = createPromptRunner({
        client,
        gateway,
        emitter: { emit, clearPromptEvents },
        conversations,
        now: () => new Date(startedAt),
        createId: () => {
            ids += 1;

            return `id-${ids}`;
        },
        finishedPromptLimit: options.finishedPromptLimit,
    });

    return {
        runner,
        events,
        bufferedPromptEvents,
        steps,
        seenMessages,
        toolCalls,
        resourceReads,
        opened,
        completed,
        removedOpenTurns,
        conversation,
        releaseTool: () => {
            const resolve = resolvers.shift();

            resolve?.(toolResult);
        },
        setToolResult: (result: McpToolCallResult) => {
            toolResult = result;
        },
        setResourceResult: (result: McpResourceReadResult) => {
            resourceResult = result;
        },
        failList: (error: Error) => {
            listFailure = error;
        },
        failTool: (error: Error) => {
            toolFailure = error;
        },
        allowSave: () => {
            saveError = undefined;
        },
        releaseSave: () => {
            const finish = saveResolvers.shift();

            finish?.();
        },
    };
};

/**
 * Event types in stream order. A `call` is `call:` plus its status, so `processing` and `failed` stay distinct.
 *
 * @param events Events the runner emitted
 * @returns One label per event
 */
const eventNames = (events: EmitterEventMap[EventType][]): string[] =>
    events.map(event => (event.type === 'call' ? `call:${event.status}` : event.type));

/**
 * A finished turn with no steps, for seeding a conversation.
 *
 * @param turnId Saved turn id
 * @param prompt Prompt text
 * @param answer Answer text
 * @returns The turn
 */
const finishedTurn = (turnId: string, prompt: string, answer: string): ConversationTurn => ({
    turnId,
    prompt,
    answer,
    startedAt,
    finishedAt: startedAt,
    domains: [],
    list: { tools: [], resources: [] },
    events: [],
});

describe('PromptRunner', () => {
    it('[HTTP-MCP-CTX-002] sends every finished turn, then the new prompt', async () => {
        const firstPrompt = 'first prompt';
        const firstAnswer = 'first answer';
        const secondPrompt = 'second prompt';
        const secondAnswer = 'second answer';
        const prompt = 'new prompt';
        const content = 'done';
        const harness = createHarness({
            turns: [finishedTurn('t1', firstPrompt, firstAnswer), finishedTurn('t2', secondPrompt, secondAnswer)],
        });

        harness.steps.push(answer(content));

        const started = await harness.runner.start({ userId, conversationId, prompt });

        await drain();

        expect(started.promptId).toBe('id-1');
        expect(harness.seenMessages[0]).toEqual([
            { role: 'user', content: firstPrompt },
            { role: 'assistant', content: firstAnswer },
            { role: 'user', content: secondPrompt },
            { role: 'assistant', content: secondAnswer },
            { role: 'user', content: prompt },
        ]);
        expect(eventNames(harness.events)).toEqual(['selecting', 'saving', 'answer']);
        expect(harness.events.find(event => event.type === 'selecting')).toMatchObject({ conversationId });
        expect(harness.events.find(event => event.type === 'answer')).toMatchObject({ conversationId });
        expect(harness.completed).toHaveLength(1);
        expect(harness.completed[0]?.turn).toMatchObject({
            turnId: 'id-2',
            prompt,
            answer: content,
            startedAt,
            finishedAt: startedAt,
            domains: [],
            events: [],
            list: { tools: [], resources: [] },
        });
        expect(harness.events.find(event => event.type === 'answer')).toMatchObject({
            content,
            prompt,
            turnId: 'id-2',
        });
    });

    it('[HTTP-MCP-PRG-010] stores the prompt as the last turn before the answer and returns that turn', async () => {
        const prompt = 'hello';
        const content = 'hi';
        const harness = createHarness({ turns: [finishedTurn('t1', 'first', 'one')] });

        harness.steps.push(answer(content));

        const started = await harness.runner.start({ userId, conversationId, prompt });

        expect(started).toEqual({ promptId: 'id-1', turn: { turnId: 'id-2', prompt, startedAt } });
        expect(harness.conversation.turns).toEqual([
            finishedTurn('t1', 'first', 'one'),
            { turnId: 'id-2', prompt, startedAt, domains: [], list: { tools: [], resources: [] }, events: [] },
        ]);

        await drain();

        expect(harness.seenMessages[0]).toEqual([
            { role: 'user', content: 'first' },
            { role: 'assistant', content: 'one' },
            { role: 'user', content: prompt },
        ]);
        expect(harness.completed).toHaveLength(1);
        expect(harness.completed[0]?.turn).toMatchObject({ turnId: 'id-2', prompt, answer: content, startedAt });
        expect(harness.conversation.turns).toHaveLength(2);
        expect(harness.events.find(event => event.type === 'answer')).toMatchObject({ turnId: 'id-2', content });
    });

    it('[HTTP-MCP-CNV-005] removes the stored prompt when the prompt stops', async () => {
        const harness = createHarness({ turns: [finishedTurn('t1', 'first', 'one')] });

        harness.steps.push(answer('hi'));

        await harness.runner.start({ userId, conversationId, prompt: 'hello' });
        harness.runner.stop('id-1', userId);
        await drain();

        expect(harness.removedOpenTurns).toEqual(['id-2']);
        expect(harness.conversation.turns).toEqual([finishedTurn('t1', 'first', 'one')]);
        expect(harness.completed).toHaveLength(0);
        expect(harness.events.some(event => event.type === 'answer')).toBe(false);
    });

    it('[HTTP-MCP-CNV-009] stops the prompt for a conversation through the stop path', async () => {
        const harness = createHarness({ turns: [finishedTurn('t1', 'first', 'one')] });

        harness.steps.push(answer('hi'));

        expect(() => harness.runner.stopByConversation('missing', userId)).not.toThrow();

        await harness.runner.start({ userId, conversationId, prompt: 'hello' });
        harness.runner.stopByConversation(conversationId, userId);
        await drain();

        expect(harness.removedOpenTurns).toEqual(['id-2']);
        expect(harness.conversation.turns).toEqual([finishedTurn('t1', 'first', 'one')]);
        expect(harness.events.some(event => event.type === 'stopped')).toBe(true);
        expect(harness.events.some(event => event.type === 'answer')).toBe(false);
    });

    it('[HTTP-MCP-CNV-005] removes the stored prompt when the prompt fails', async () => {
        const harness = createHarness();

        harness.failList(
            new ExternalServiceException(ErrorMessage.MCP_SERVER_REQUEST_FAILED, {
                error: new Error('MCP list failed'),
            })
        );

        await harness.runner.start({ userId, conversationId, prompt: 'hello' });
        await drain();

        expect(harness.removedOpenTurns).toEqual(['id-2']);
        expect(harness.conversation.turns).toEqual([]);
        expect(harness.completed).toHaveLength(0);
        expect(eventNames(harness.events)).toEqual(['selecting', 'error']);
    });

    it('[HTTP-MCP-PRG-008] rejects a start while the conversation already holds a waiting prompt', async () => {
        const waiting: ConversationTurn = {
            turnId: 'waiting',
            prompt: 'hello',
            startedAt,
            domains: [],
            list: { tools: [], resources: [] },
            events: [],
        };
        const harness = createHarness({ turns: [waiting] });

        await expect(harness.runner.start({ userId, conversationId, prompt: 'another' })).rejects.toMatchObject({
            message: ErrorMessage.MCP_CONVERSATION_BUSY,
        });
        expect(harness.conversation.turns).toEqual([waiting]);
        expect(harness.runner.getActivePromptsForUser(userId)).toEqual([]);
        expect(harness.events).toEqual([]);
    });

    it('[HTTP-MCP-CTX-001] sends only the selected turns, in saved order', async () => {
        const olderPrompt = 'older';
        const olderAnswer = 'old answer';
        const newerPrompt = 'newer';
        const newerAnswer = 'new answer';
        const prompt = 'follow up';
        const harness = createHarness({
            turns: [finishedTurn('older', olderPrompt, olderAnswer), finishedTurn('newer', newerPrompt, newerAnswer)],
        });

        harness.steps.push(answer('ok'));

        await harness.runner.start({
            userId,
            conversationId,
            prompt,
            turnIds: ['newer', 'older'],
        });
        await drain();

        expect(harness.seenMessages[0]).toEqual([
            { role: 'user', content: olderPrompt },
            { role: 'assistant', content: olderAnswer },
            { role: 'user', content: newerPrompt },
            { role: 'assistant', content: newerAnswer },
            { role: 'user', content: prompt },
        ]);
    });

    it('[HTTP-MCP-CTX-003] rejects a turn id that is not a finished turn and does not reserve the conversation', async () => {
        const harness = createHarness({
            turns: [finishedTurn('saved', 'p', 'a')],
        });

        await expect(
            harness.runner.start({ userId, conversationId, prompt: 'next', turnIds: ['missing'] })
        ).rejects.toMatchObject({ message: ErrorMessage.MCP_TURN_NOT_IN_CONVERSATION });

        expect(harness.events).toEqual([]);
        expect(harness.conversation.turns).toHaveLength(1);

        harness.steps.push(answer('ok'));

        const started = await harness.runner.start({ userId, conversationId, prompt: 'next' });

        expect(started.promptId).toBe('id-1');
    });

    it('[HTTP-MCP-CTX-003] rejects a repeated turn id and does not reserve the conversation', async () => {
        const harness = createHarness({
            turns: [finishedTurn('saved', 'p', 'a')],
        });

        await expect(
            harness.runner.start({ userId, conversationId, prompt: 'next', turnIds: ['saved', 'saved'] })
        ).rejects.toMatchObject({ message: ErrorMessage.MCP_TURN_NOT_IN_CONVERSATION });

        expect(harness.events).toEqual([]);
        expect(harness.conversation.turns).toHaveLength(1);

        harness.steps.push(answer('ok'));

        const started = await harness.runner.start({ userId, conversationId, prompt: 'next' });

        expect(started.promptId).toBe('id-1');
    });

    it('[HTTP-MCP-PRG-008] rejects a second prompt while one is being answered, including on permission', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.steps.push(selection(name, domain, 'tool', { text: 'hi' }));

        await harness.runner.start({ userId, conversationId, prompt: 'send it' });
        await drain();

        await expect(harness.runner.start({ userId, conversationId, prompt: 'again' })).rejects.toMatchObject({
            message: ErrorMessage.MCP_CONVERSATION_BUSY,
        });

        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        harness.steps.push(answer('sent'));
        await drain();

        const next = await harness.runner.start({ userId, conversationId, prompt: 'again' });

        expect(next.promptId).toBe('id-3');
        expect(harness.bufferedPromptEvents).toEqual([]);
    });

    it('[HTTP-MCP-SEL-001] asks with the arguments, and the call carries those same arguments', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const args = { text: 'hello' };
        const harness = createHarness({
            list: {
                tools: [
                    tool(name, domain, {
                        type: 'object',
                        properties: { text: { type: 'string' } },
                        required: ['text'],
                    }),
                ],
                resources: [],
                templates: [],
            },
        });

        harness.steps.push(selection(name, domain, 'tool', args), answer('sent'));

        await harness.runner.start({ userId, conversationId, prompt: 'say hello' });
        await drain();

        const permission = harness.events.find(event => event.type === 'permission');

        expect(permission).toMatchObject({ domain, name, kind: 'tool', arguments: args });
        expect(harness.runner.getActivePromptsForUser(userId)).toEqual([
            { promptId: 'id-1', conversationId, prompt: 'say hello', phase: 'permission' },
        ]);

        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        await drain();

        expect(harness.toolCalls[0]).toEqual({ name, args });
        expect(harness.events.find(event => event.type === 'call' && event.status === 'processing')).toMatchObject({
            arguments: args,
        });
        expect(harness.runner.getActivePromptsForUser(userId)).toEqual([]);

        const finished = harness.events.find(event => event.type === 'answer');

        expect(finished).toMatchObject({
            content: 'sent',
            startedAt,
            finishedAt: startedAt,
            list: {
                tools: [{ domain, name, argumentFields: [{ name: 'text', type: 'string', required: true }] }],
                resources: [],
            },
            domains: [{ name: domain, tools: [{ name }], resources: [] }],
        });
    });

    it('[HTTP-MCP-ARG-001] builds the next arguments from the earlier result', async () => {
        const domain = 'whatsapp';
        const firstName = 'search';
        const secondName = 'send';
        const firstArgs = { query: 'ada' };
        const secondArgs = { text: 'ada@example.com' };
        const harness = createHarness({
            list: { tools: [tool(firstName, domain), tool(secondName, domain)], resources: [], templates: [] },
        });

        harness.setToolResult({ content: [{ type: 'text', text: 'ada@example.com' }] });
        harness.steps.push(
            selection(firstName, domain, 'tool', firstArgs),
            selection(secondName, domain, 'tool', secondArgs),
            answer('done')
        );

        await harness.runner.start({ userId, conversationId, prompt: 'find ada and send' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name: firstName, kind: 'tool' });
        await drain();

        expect(harness.seenMessages[1]).toContainEqual({ role: 'tool', content: 'ada@example.com' });

        harness.runner.permit('id-1', userId, { domain, name: secondName, kind: 'tool' });
        await drain();

        expect(harness.toolCalls[1]?.args).toEqual(secondArgs);
    });

    it('[FR-MCP-CMP-002] expresses a flat tool record as a field list', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const record = { id: 'id-100', count: 42 };
        const source = JSON.stringify(record, null, 2);
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.setToolResult({ content: [{ type: 'text', text: source }] });
        harness.steps.push(selection(name, domain, 'tool', { text: 'hi' }), answer('sent'));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        await drain();

        const finished = harness.events.find(event => event.type === 'answer');

        expect(finished).toMatchObject({
            messages: [
                { role: 'user', content: 'send' },
                { role: 'tool', content: 'id: id-100\ncount: 42' },
            ],
        });
        expect(harness.completed[0]?.turn.events).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    type: 'call',
                    status: 'succeeded',
                    result: { content: [{ type: 'text', text: source }] },
                }),
            ])
        );
    });

    it('[FR-MCP-CMP-002] expresses a record in place of the sentence around it', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const sentence = 'The chat id is id-100 and the count is 42.';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.setToolResult({
            content: [{ type: 'text', text: sentence }],
            structuredContent: { id: 'id-100', count: 42 },
        });
        harness.steps.push(selection(name, domain, 'tool'), answer('sent'));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        await drain();

        const finished = harness.events.find(event => event.type === 'answer');

        expect(finished).toMatchObject({
            messages: [
                { role: 'user', content: 'send' },
                { role: 'tool', content: 'id: id-100\ncount: 42' },
            ],
        });
        expect(harness.completed[0]?.turn.events).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    type: 'call',
                    status: 'succeeded',
                    result: { content: [{ type: 'text', text: sentence }] },
                }),
            ])
        );
    });

    it('[FR-MCP-CMP-002] expresses a nested resource record as JSON', async () => {
        const domain = 'whatsapp';
        const name = 'inbox';
        const uri = 'whatsapp://inbox';
        const record = { id: 'family', messages: [{ from: 'Alex', text: 'Dinner' }] };
        const source = JSON.stringify(record, null, 2);
        const harness = createHarness({
            list: { tools: [], resources: [resource(name, domain, uri)], templates: [] },
        });

        harness.setResourceResult({ contents: [{ uri, text: source }] });
        harness.steps.push(selection(name, domain, 'resource'), answer('read'));

        await harness.runner.start({ userId, conversationId, prompt: 'open the inbox' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'resource' });
        await drain();

        const finished = harness.events.find(event => event.type === 'answer');

        expect(finished).toMatchObject({
            messages: [
                { role: 'user', content: 'open the inbox' },
                { role: 'resource', content: JSON.stringify(record) },
            ],
        });
        expect(harness.completed[0]?.turn.events).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    type: 'call',
                    status: 'succeeded',
                    result: { contents: [{ uri, text: source }] },
                }),
            ])
        );
    });

    it('[HTTP-MCP-SEL-007] asks permission for each call from one model response before the next request', async () => {
        const domain = 'whatsapp';
        const firstName = 'search';
        const secondName = 'send';
        const firstArgs = { query: 'ada' };
        const secondArgs = { text: 'hi' };
        const harness = createHarness({
            list: { tools: [tool(firstName, domain), tool(secondName, domain)], resources: [], templates: [] },
        });

        harness.steps.push(
            {
                type: 'selections',
                items: [
                    { domain, name: firstName, kind: 'tool', arguments: firstArgs },
                    { domain, name: secondName, kind: 'tool', arguments: secondArgs },
                ],
            },
            answer('done')
        );

        await harness.runner.start({ userId, conversationId, prompt: 'find ada and send' });
        await drain();

        expect(harness.seenMessages).toHaveLength(1);

        harness.runner.permit('id-1', userId, { domain, name: firstName, kind: 'tool' });
        await drain();

        expect(harness.seenMessages).toHaveLength(1);
        expect(harness.toolCalls).toEqual([{ name: firstName, args: firstArgs }]);

        harness.runner.permit('id-1', userId, { domain, name: secondName, kind: 'tool' });
        await drain();

        expect(harness.seenMessages).toHaveLength(2);
        expect(harness.toolCalls).toEqual([
            { name: firstName, args: firstArgs },
            { name: secondName, args: secondArgs },
        ]);
        expect(eventNames(harness.events)).toEqual([
            'selecting',
            'permission',
            'call:processing',
            'call:succeeded',
            'permission',
            'call:processing',
            'call:succeeded',
            'answering',
            'saving',
            'answer',
        ]);
    });

    it('[HTTP-MCP-PRG-011] reports answering after a settled batch and before the next model step', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.steps.push(selection(name, domain, 'tool', { text: 'hi' }));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        await drain();

        expect(eventNames(harness.events)).toEqual([
            'selecting',
            'permission',
            'call:processing',
            'call:succeeded',
            'answering',
        ]);
        expect(harness.runner.getActivePromptsForUser(userId)).toEqual([
            { promptId: 'id-1', conversationId, prompt: 'send', phase: 'answering' },
        ]);
        expect(harness.bufferedPromptEvents.map(event => event.type)).toEqual([
            'selecting',
            'permission',
            'call',
            'call',
            'answering',
        ]);
        expect(harness.seenMessages[1]).toContainEqual({ role: 'tool', content: 'tool text' });

        harness.runner.stop('id-1', userId);
        await drain();
    });

    it('[HTTP-MCP-PRG-011] reports answering after a refused call in that batch', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.steps.push(selection(name, domain, 'tool', { text: 'no' }));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.refuse('id-1', userId, { domain, name, kind: 'tool' });
        await drain();

        expect(eventNames(harness.events)).toEqual(['selecting', 'permission', 'call:refused', 'answering']);
        expect(harness.runner.getActivePromptsForUser(userId)).toEqual([
            { promptId: 'id-1', conversationId, prompt: 'send', phase: 'answering' },
        ]);

        harness.runner.stop('id-1', userId);
        await drain();
    });

    it('[HTTP-MCP-PRG-011] asks permission when the next step selects another tool', async () => {
        const domain = 'whatsapp';
        const firstName = 'search';
        const secondName = 'send';
        const harness = createHarness({
            list: { tools: [tool(firstName, domain), tool(secondName, domain)], resources: [], templates: [] },
        });

        harness.steps.push(selection(firstName, domain, 'tool'), selection(secondName, domain, 'tool'), answer('done'));

        await harness.runner.start({ userId, conversationId, prompt: 'find and send' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name: firstName, kind: 'tool' });
        await drain();

        expect(eventNames(harness.events)).toEqual([
            'selecting',
            'permission',
            'call:processing',
            'call:succeeded',
            'answering',
            'permission',
        ]);
        expect(harness.runner.getActivePromptsForUser(userId)).toEqual([
            { promptId: 'id-1', conversationId, prompt: 'find and send', phase: 'permission' },
        ]);

        harness.runner.stop('id-1', userId);
        await drain();
    });

    it('[HTTP-MCP-STP-001] stops while the model is working on the next step', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.steps.push(selection(name, domain, 'tool'));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        await drain();
        harness.runner.stop('id-1', userId);
        await drain();

        expect(eventNames(harness.events)).toEqual([
            'selecting',
            'permission',
            'call:processing',
            'call:succeeded',
            'answering',
            'stopped',
        ]);
        expect(harness.events.some(event => event.type === 'answer' || event.type === 'saving')).toBe(false);
        expect(harness.runner.getActivePromptsForUser(userId)).toEqual([]);
    });

    it('[HTTP-MCP-SEL-005] records a refusal and continues without listing it as used', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.steps.push(selection(name, domain, 'tool', { text: 'no' }), answer('skipped'));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.refuse('id-1', userId, { domain, name, kind: 'tool' });
        await drain();

        expect(eventNames(harness.events)).toEqual([
            'selecting',
            'permission',
            'call:refused',
            'answering',
            'saving',
            'answer',
        ]);
        expect(harness.toolCalls).toHaveLength(0);

        const finished = harness.events.find(event => event.type === 'answer');

        expect(finished).toMatchObject({
            domains: [],
            messages: [
                { role: 'user', content: 'send' },
                { role: 'tool', content: 'The user refused this tool.' },
            ],
        });
    });

    it('[HTTP-MCP-CNV-007] saves permission and call steps on the finished turn', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const refusedArgs = { text: 'no' };
        const sentArgs = { text: 'hi' };
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.steps.push(
            selection(name, domain, 'tool', refusedArgs),
            selection(name, domain, 'tool', sentArgs),
            answer('sent')
        );

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.refuse('id-1', userId, { domain, name, kind: 'tool' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        await drain();

        expect(harness.completed).toHaveLength(1);
        expect(harness.completed[0]?.turn.events).toEqual([
            { type: 'permission', domain, name, kind: 'tool', arguments: refusedArgs },
            { type: 'call', status: 'refused', domain, name, kind: 'tool', arguments: refusedArgs },
            { type: 'permission', domain, name, kind: 'tool', arguments: sentArgs },
            { type: 'call', status: 'processing', domain, name, kind: 'tool', arguments: sentArgs },
            {
                type: 'call',
                status: 'succeeded',
                domain,
                name,
                kind: 'tool',
                arguments: sentArgs,
                result: { content: [{ type: 'text', text: 'tool text' }] },
            },
        ]);
        expect(harness.completed[0]?.turn).toMatchObject({
            startedAt,
            finishedAt: startedAt,
            domains: [{ name: domain, tools: [{ name }], resources: [] }],
            list: { tools: [{ domain, name, argumentFields: [] }], resources: [] },
        });
        expect(harness.completed[0]?.turn.events.some(event => 'userId' in event || 'promptId' in event)).toBe(false);
    });

    it('[HTTP-MCP-SEL-004] rejects a permit that is not the pending ask', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.steps.push(selection(name, domain, 'tool'));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();

        expect(() => harness.runner.permit('id-1', userId, { domain, name: 'other', kind: 'tool' })).toThrow(
            BusinessLogicException
        );
        expect(harness.runner.getActivePromptsForUser(userId)).toEqual([
            expect.objectContaining({ promptId: 'id-1', phase: 'permission' }),
        ]);

        harness.runner.stop('id-1', userId);
        await drain();
    });

    it('[HTTP-MCP-FLR-001] continues after a tool reports failure and still lists it as used', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.setToolResult({ content: [{ type: 'text', text: 'nope' }], isError: true });
        harness.steps.push(selection(name, domain, 'tool'), answer('continued'));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        await drain();

        expect(eventNames(harness.events)).toEqual([
            'selecting',
            'permission',
            'call:processing',
            'call:failed',
            'answering',
            'saving',
            'answer',
        ]);

        const finished = harness.events.find(event => event.type === 'answer');

        expect(finished).toMatchObject({
            domains: [{ name: domain, tools: [{ name }], resources: [] }],
            messages: expect.arrayContaining([{ role: 'tool', content: 'nope' }]),
        });
        expect(harness.completed).toHaveLength(1);
    });

    it('[HTTP-MCP-FLR-002] ends on a provider failure and leaves the conversation unchanged', async () => {
        const harness = createHarness();

        harness.steps.push(
            new ExternalServiceException(ErrorMessage.MODEL_PROVIDER_REQUEST_FAILED, {
                error: new Error('Chat completion failed with status 500'),
            })
        );

        await harness.runner.start({ userId, conversationId, prompt: 'hi' });
        await drain();

        expect(eventNames(harness.events)).toEqual(['selecting', 'error']);
        expect(harness.events.find(event => event.type === 'error')).toMatchObject({
            context: 'Chat completion failed with status 500',
            list: { tools: [], resources: [] },
        });
        expect(harness.completed).toHaveLength(0);

        harness.steps.push(answer('later'));

        await expect(harness.runner.start({ userId, conversationId, prompt: 'again' })).resolves.toMatchObject({
            promptId: 'id-3',
        });
        await drain();
    });

    it('[HTTP-MCP-FLR-002] ends on a server failure while a call is in flight', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({
            list: { tools: [tool(name, domain)], resources: [], templates: [] },
        });

        harness.steps.push(selection(name, domain, 'tool'));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.failTool(
            new ExternalServiceException(ErrorMessage.MCP_SERVER_REQUEST_FAILED, {
                error: new Error('tools/call failed with status 500'),
            })
        );
        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        await drain();

        expect(eventNames(harness.events)).toEqual(['selecting', 'permission', 'call:processing', 'error']);
        expect(harness.events.find(event => event.type === 'error')).toMatchObject({
            context: 'tools/call failed with status 500',
        });
        expect(harness.completed).toHaveLength(0);
    });

    it('[HTTP-MCP-FLR-003] ends with error when the finished answer cannot be kept', async () => {
        const prompt = 'save me';
        const harness = createHarness({ saveError: new Error('save failed') });

        harness.steps.push(answer('unsaved'));

        await harness.runner.start({ userId, conversationId, prompt });
        await drain();

        expect(eventNames(harness.events)).toEqual(['selecting', 'saving', 'error']);
        expect(harness.events.find(event => event.type === 'error')).toMatchObject({
            context: 'save failed',
            messages: [{ role: 'user', content: prompt }],
            list: { tools: [], resources: [] },
        });
        expect(harness.events.some(event => event.type === 'answer')).toBe(false);
        expect(harness.completed).toHaveLength(0);
        expect(harness.conversation.turns).toHaveLength(0);
        expect(harness.bufferedPromptEvents).toEqual([]);

        harness.allowSave();
        harness.steps.push(answer('later'));

        await expect(harness.runner.start({ userId, conversationId, prompt: 'again' })).resolves.toEqual({
            promptId: expect.any(String),
            turn: expect.objectContaining({ prompt: 'again' }),
        });
        await drain();

        expect(harness.completed).toHaveLength(1);
        expect(harness.completed[0]?.turn.answer).toBe('later');
    });

    it('[HTTP-MCP-PRG-005] emits saving when the save starts and answer after the turn is stored', async () => {
        const harness = createHarness({ pauseSave: true });

        harness.steps.push(answer('stored'));

        await harness.runner.start({ userId, conversationId, prompt: 'save me' });
        await drain();

        expect(eventNames(harness.events)).toEqual(['selecting', 'saving']);
        expect(harness.events.some(event => event.type === 'answer')).toBe(false);
        expect(harness.completed).toHaveLength(0);
        expect(harness.runner.getActivePromptsForUser(userId)).toEqual([
            { promptId: 'id-1', conversationId, prompt: 'save me', phase: 'saving' },
        ]);
        expect(harness.runner.getActivePromptsForUser(otherUserId)).toEqual([]);
        expect(harness.bufferedPromptEvents.map(event => event.type)).toEqual(['selecting', 'saving']);

        harness.releaseSave();
        await drain();

        expect(eventNames(harness.events)).toEqual(['selecting', 'saving', 'answer']);
        expect(harness.bufferedPromptEvents).toEqual([]);
        expect(harness.completed).toHaveLength(1);
        expect(harness.completed[0]?.turn.answer).toBe('stored');
    });

    it('[HTTP-MCP-STP-001] stops during the save and does not emit answer', async () => {
        const harness = createHarness({ pauseSave: true });

        harness.steps.push(answer('stored'));

        await harness.runner.start({ userId, conversationId, prompt: 'save me' });
        await drain();
        harness.runner.stop('id-1', userId);
        expect(harness.bufferedPromptEvents).toEqual([]);
        harness.releaseSave();
        await drain();

        expect(eventNames(harness.events)).toEqual(['selecting', 'saving', 'stopped']);
        expect(harness.events.some(event => event.type === 'answer')).toBe(false);
    });

    it('[HTTP-MCP-STP-001] stops an open ask and does not run the tool', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.steps.push(selection(name, domain, 'tool', { text: 'hi' }));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.stop('id-1', userId);
        await drain();

        expect(eventNames(harness.events)).toEqual(['selecting', 'permission', 'stopped']);
        expect(harness.toolCalls).toHaveLength(0);
        expect(harness.completed).toHaveLength(0);
        expect(harness.events.find(event => event.type === 'stopped')).toMatchObject({
            messages: [{ role: 'user', content: 'send' }],
            list: { tools: [{ domain, name, argumentFields: [] }], resources: [] },
        });
    });

    it('[HTTP-MCP-STP-001] cancels an in-flight call and does not report it succeeded or failed', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({
            list: { tools: [tool(name, domain)], resources: [], templates: [] },
            pauseTools: true,
        });

        harness.steps.push(selection(name, domain, 'tool'));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'tool' });
        await drain();
        harness.runner.stop('id-1', userId);
        await drain();

        expect(eventNames(harness.events)).toEqual(['selecting', 'permission', 'call:processing', 'stopped']);
    });

    it('[HTTP-MCP-STP-002] rejects a stop after the prompt has answered', async () => {
        const harness = createHarness();

        harness.steps.push(answer('done'));

        await harness.runner.start({ userId, conversationId, prompt: 'hi' });
        await drain();

        expect(() => harness.runner.stop('id-1', userId)).toThrow(BusinessLogicException);
        expect(() => harness.runner.permit('id-1', userId, { domain: 'whatsapp', name: 'send', kind: 'tool' })).toThrow(
            BusinessLogicException
        );
    });

    it('[HTTP-MCP-OWN-001] hides another user and an unknown id', async () => {
        const domain = 'whatsapp';
        const name = 'send';
        const harness = createHarness({ list: { tools: [tool(name, domain)], resources: [], templates: [] } });

        harness.steps.push(selection(name, domain, 'tool'));

        await harness.runner.start({ userId, conversationId, prompt: 'send' });
        await drain();

        expect(() => harness.runner.permit('id-1', otherUserId, { domain, name, kind: 'tool' })).toThrow(
            ResourceNotFoundException
        );
        expect(() => harness.runner.stop('missing', userId)).toThrow(ResourceNotFoundException);
        expect(harness.runner.getActivePromptsForUser(userId)).toHaveLength(1);
        expect(harness.runner.getActivePromptsForUser(otherUserId)).toEqual([]);

        await expect(harness.runner.start({ userId: otherUserId, conversationId, prompt: 'nope' })).rejects.toThrow(
            ResourceNotFoundException
        );

        harness.runner.stop('id-1', userId);
        await drain();
    });

    it('forgets a finished prompt once the memory cap drops it', async () => {
        const harness = createHarness({ finishedPromptLimit: 1 });

        harness.steps.push(answer('one'));
        await harness.runner.start({ userId, conversationId, prompt: 'first' });
        await drain();

        harness.steps.push(answer('two'));
        await harness.runner.start({ userId, conversationId, prompt: 'second' });
        await drain();

        expect(() => harness.runner.stop('id-1', userId)).toThrow(ResourceNotFoundException);
        expect(() => harness.runner.stop('id-3', userId)).toThrow(BusinessLogicException);
    });

    it('reads a concrete resource by the URI from the list', async () => {
        const domain = 'whatsapp';
        const name = 'inbox';
        const uri = 'whatsapp://inbox';
        const harness = createHarness({
            list: { tools: [], resources: [resource(name, domain, uri)], templates: [] },
        });

        harness.steps.push(selection(name, domain, 'resource'), answer('read'));

        await harness.runner.start({ userId, conversationId, prompt: 'open the inbox' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'resource' });
        await drain();

        expect(harness.resourceReads).toEqual([uri]);
    });

    it('[HTTP-MCP-ARG-002] reads a resource template with the arguments filled in', async () => {
        const domain = 'whatsapp';
        const name = 'chat';
        const uriTemplate = 'whatsapp://chats/{chatId}';
        const harness = createHarness({
            list: { tools: [], resources: [], templates: [template(name, domain, uriTemplate)] },
        });

        harness.steps.push(selection(name, domain, 'resource', { chatId: '42' }), answer('read'));

        await harness.runner.start({ userId, conversationId, prompt: 'open the chat' });
        await drain();
        harness.runner.permit('id-1', userId, { domain, name, kind: 'resource' });
        await drain();

        expect(harness.resourceReads).toEqual(['whatsapp://chats/42']);

        const finished = harness.events.find(event => event.type === 'answer');

        expect(finished).toMatchObject({
            list: { resources: [{ domain, name, uriTemplate }] },
            domains: [{ name: domain, tools: [], resources: [{ name }] }],
            messages: expect.arrayContaining([{ role: 'resource', content: 'resource text' }]),
        });
    });

    it('omits the list when the server fails before the list arrives', async () => {
        const harness = createHarness();

        harness.failList(
            new ExternalServiceException(ErrorMessage.MCP_SERVER_REQUEST_FAILED, {
                error: new Error('MCP list failed'),
            })
        );

        await harness.runner.start({ userId, conversationId, prompt: 'hi' });
        await drain();

        const errorEvent = harness.events.find(event => event.type === 'error');

        expect(errorEvent).toMatchObject({ context: 'MCP list failed' });
        expect(errorEvent && 'list' in errorEvent).toBe(false);
    });
});
