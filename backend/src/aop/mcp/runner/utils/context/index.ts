import type { ConversationTurn } from 'aop/db/mongo/repository/conversations/types';
import { BusinessLogicException } from 'aop/exceptions';
import type { ModelMessage } from 'aop/mcp/gateway/types';

import { ErrorMessage } from 'shared/enums/error-messages';

/**
 * Keeps the finished turns named by `turnIds`, in the order they were saved.
 * An omitted or empty list keeps every turn.
 *
 * @param turns Finished turns on the conversation, oldest first
 * @param turnIds Ids the prompt asked for, or omitted
 * @returns The turns that will be sent to the model
 * @throws BusinessLogicException when an id is missing, duplicated, or not a finished turn of this conversation
 */
const selectTurns = (turns: ConversationTurn[], turnIds: string[] | undefined): ConversationTurn[] => {
    const finished = turns.filter(turn => turn.finishedAt !== undefined && turn.answer !== undefined);

    if (!turnIds || turnIds.length === 0) {
        return finished;
    }

    const seen = new Set<string>();

    for (const turnId of turnIds) {
        if (seen.has(turnId)) {
            throw new BusinessLogicException(ErrorMessage.MCP_TURN_NOT_IN_CONVERSATION);
        }

        seen.add(turnId);
    }

    const selected = finished.filter(turn => seen.has(turn.turnId));

    if (selected.length !== seen.size) {
        throw new BusinessLogicException(ErrorMessage.MCP_TURN_NOT_IN_CONVERSATION);
    }

    return selected;
};

/**
 * Seeds the model messages from finished turns, then the new prompt.
 * Each old prompt is `user` and its answer is `assistant`.
 *
 * @param turns Turns to include, oldest first
 * @param prompt The new prompt
 * @returns Messages the first step sees
 */
const seedMessages = (turns: ConversationTurn[], prompt: string): ModelMessage[] => {
    const messages: ModelMessage[] = [];

    for (const turn of turns) {
        if (turn.answer === undefined) {
            continue;
        }

        messages.push({ role: 'user', content: turn.prompt }, { role: 'assistant', content: turn.answer });
    }

    messages.push({ role: 'user', content: prompt });

    return messages;
};

export { seedMessages, selectTurns };
