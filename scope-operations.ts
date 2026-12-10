import {runGroupOperation,groupOperationNames,type QqBotGroupOperation,type QqBotGroupOperationResult,type QqBotGroupOperationRequest} from "./group-operations.ts";
import {runGuildOperation,guildOperationNames,type QqBotGuildOperation,type QqBotGuildOperationResult} from "./guild-operations.ts";
import type {QqBotConversation} from "./protocol.ts";
export type QqBotScopeOperation=QqBotGroupOperation|QqBotGuildOperation;
export type QqBotScopeOperationResult=QqBotGroupOperationResult|QqBotGuildOperationResult;
export const scopeOperationNames=[...groupOperationNames,...guildOperationNames] as const;
export type QqBotScopeOperationName=typeof scopeOperationNames[number];
/** Caller is the trusted host, responsible for the current actor's permissions and confirmation. */
export function runScopeOperation(conversation:QqBotConversation,operation:QqBotScopeOperation,request:QqBotGroupOperationRequest,signal:AbortSignal):Promise<QqBotScopeOperationResult>{
  if(operation.type.startsWith("group.")&&conversation.transportKind==="group")return runGroupOperation(conversation.id,operation as QqBotGroupOperation,request,signal);
  if(operation.type.startsWith("guild.")&&(conversation.transportKind==="guild"||conversation.transportKind==="dm")&&conversation.parentId)
    return runGuildOperation(conversation.parentId,conversation.transportKind==="guild"?conversation.id:undefined,operation as QqBotGuildOperation,request,signal);
  return Promise.resolve({status:"unsupported",failure:{stage:"authorization",reason:"scope"}});
}
