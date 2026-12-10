import { opaqueId, object } from "./protocol-values.ts";

export const groupOperationNames = ["group.info", "group.bot-state", "group.member", "group.mute-status", "group.mute-members",
  "group.join-requests", "group.approve-join", "group.blacklist", "group.set-blacklist", "group.remove-members"] as const;
export type QqBotGroupOperation =
  | { readonly type: "group.info" | "group.bot-state" | "group.mute-status" }
  | { readonly type: "group.member"; readonly memberId: string }
  | { readonly type: "group.join-requests" | "group.blacklist"; readonly cursor?: string; readonly limit?: number }
  | { readonly type: "group.mute-members"; readonly members: readonly { readonly op: "add" | "update" | "del"; readonly memberId: string; readonly expiresAt?: string }[] }
  | { readonly type: "group.approve-join"; readonly memberId: string; readonly action: "approve" | "decline";
      readonly requestId?: string; readonly reason?: string; readonly addToBlacklist?: boolean }
  | { readonly type: "group.set-blacklist"; readonly action: "add" | "del"; readonly members: readonly string[] }
  | { readonly type: "group.remove-members"; readonly members: readonly string[] };
export type QqBotGroupOperationResult = { readonly status: "ok" | "partial"; readonly data: unknown } |
  { readonly status: "rejected" | "unknown" | "unsupported"; readonly failure?: {
      readonly stage: "authorization" | "authentication" | "operation"; readonly reason: string; readonly httpStatus?: number; readonly code?: number } };
export type QqBotGroupOperationRequest = (path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", signal: AbortSignal,
  body?: Readonly<Record<string, unknown>>) => Promise<{ readonly status: number; readonly body: unknown }>;

const text = (value: unknown, max: number, empty = false): value is string => typeof value === "string" &&
  (empty || value.length > 0) && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
const exact = (row: Readonly<Record<string, unknown>>, keys: readonly string[]) => Object.keys(row).every(key => keys.includes(key));
const ids = (value: unknown): value is readonly string[] => Array.isArray(value) && value.length > 0 && value.length <= 20 &&
  value.every(item => opaqueId(item)) && new Set(value).size === value.length;
const role = (value: unknown) => value === "member" || value === "admin" || value === "owner";
const timestamp = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/u.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [year, month, day, hour, minute, second] = match.slice(1,7).map(Number);
  return month! >= 1 && month! <= 12 && day! >= 1 && day! <= new Date(Date.UTC(year!,month!,0)).getUTCDate() &&
    hour! <= 23 && minute! <= 59 && second! <= 59;
};
const failed = (status: "rejected" | "unknown" | "unsupported", reason: string, httpStatus?: number, code?: number): QqBotGroupOperationResult =>
  ({status,failure:{stage:httpStatus===401?"authentication":"operation",reason,...(httpStatus!==undefined&&{httpStatus}),...(code!==undefined&&{code})}});
const emptyAck = (body: unknown, status: number) => status === 204 && body === undefined || !!object(body) &&
  Object.keys(object(body)!).every(key => ["code","err_code","message","trace_id"].includes(key));
const cursor = (value: unknown) => value === undefined || text(value,4096,true);
const page = (row: Readonly<Record<string,unknown>>, limit: number) => cursor(row.cursor) &&
  (row.limit === undefined || typeof row.limit === "number" && Number.isInteger(row.limit) && row.limit >= 1 && row.limit <= limit);
function query(base: string, row: Readonly<Record<string,unknown>>) {
  const values = new URLSearchParams();
  if (row.cursor !== undefined) values.set("cursor",String(row.cursor));
  if (row.limit !== undefined) values.set("limit",String(row.limit));
  return base + (values.size ? "?"+values.toString() : "");
}

/** Protocol mechanics only. The trusted host must separately authorize the current actor and operator capability. */
export async function runGroupOperation(groupId: string, input: QqBotGroupOperation, request: QqBotGroupOperationRequest,
  signal: AbortSignal): Promise<QqBotGroupOperationResult> {
  if (signal.aborted) return failed("rejected","cancelled");
  const row = object(input);
  if (!opaqueId(groupId) || !row || !groupOperationNames.includes(row.type as typeof groupOperationNames[number])) return failed("unsupported","invalid-operation");
  const base = "/v2/groups/"+encodeURIComponent(groupId);
  let path: string, method: "GET" | "POST" = "GET", body: Readonly<Record<string,unknown>> | undefined;
  switch(input.type) {
    case "group.info": case "group.bot-state": case "group.mute-status":
      if (!exact(row,["type"])) return failed("unsupported","invalid-parameters");
      path = base + ({"group.info":"/info","group.bot-state":"/bot_state","group.mute-status":"/restrict_chat_setting"}[input.type]); break;
    case "group.member":
      if (!exact(row,["type","memberId"]) || !opaqueId(input.memberId)) return failed("unsupported","invalid-parameters");
      path=base+"/members/"+encodeURIComponent(input.memberId); break;
    case "group.join-requests": case "group.blacklist": {
      const limit=input.type==="group.join-requests"?50:100;
      if (!exact(row,["type","cursor","limit"]) || !page(row,limit)) return failed("unsupported","invalid-parameters");
      // Generated GET pages label the cursor fields "request body"; use HTTP query, not a forbidden fetch GET body.
      path=query(base+(input.type==="group.join-requests"?"/join_request_list":"/member_blacklist"),row); break;
    }
    case "group.mute-members": {
      if (!exact(row,["type","members"]) || !Array.isArray(input.members) || !input.members.length || input.members.length>20) return failed("unsupported","invalid-parameters");
      const seen=new Set<string>();const members:Record<string,unknown>[]=[];const now=Date.now();
      for (const member of input.members) {
        const value=object(member);
        if (!value || !exact(value,["op","memberId","expiresAt"]) || !["add","update","del"].includes(member.op) || !opaqueId(member.memberId) || seen.has(member.memberId)) return failed("unsupported","invalid-parameters");
        seen.add(member.memberId);
        if (member.op === "del") { if (member.expiresAt!==undefined && member.expiresAt!=="") return failed("unsupported","invalid-parameters"); }
        else if (!timestamp(member.expiresAt) || Date.parse(member.expiresAt)<=now || Date.parse(member.expiresAt)>now+30*24*60*60_000) return failed("unsupported","invalid-parameters");
        members.push({op:member.op,member_openid:member.memberId,...(member.expiresAt!==undefined&&{mute_expire_at:member.expiresAt})});
      }
      path=base+"/restrict_chat_setting";method="POST";body={members};break;
    }
    case "group.approve-join":
      if (!exact(row,["type","memberId","action","requestId","reason","addToBlacklist"]) || !opaqueId(input.memberId) || !["approve","decline"].includes(input.action) ||
          input.requestId!==undefined && !text(input.requestId,4096) || input.reason!==undefined && !text(input.reason,2048,true) ||
          input.addToBlacklist!==undefined && typeof input.addToBlacklist!=="boolean" || input.action==="approve" && (input.reason!==undefined || input.addToBlacklist!==undefined)) return failed("unsupported","invalid-parameters");
      path=base+"/approval_join_request/"+encodeURIComponent(input.memberId);method="POST";
      body={op:input.action,...(input.requestId!==undefined&&{join_request_id:input.requestId}),...(input.reason!==undefined&&{reject_reason:input.reason}),
        ...(input.addToBlacklist!==undefined&&{add_to_member_blacklist:input.addToBlacklist})};break;
    case "group.set-blacklist":
      if (!exact(row,["type","action","members"]) || !["add","del"].includes(input.action) || !ids(input.members)) return failed("unsupported","invalid-parameters");
      path=base+"/member_blacklist";method="POST";body={op:input.action,member_openids:[...input.members]};break;
    case "group.remove-members":
      if (!exact(row,["type","members"]) || !ids(input.members)) return failed("unsupported","invalid-parameters");
      path=base+"/batch_remove_members";method="POST";body={member_openids:[...input.members]};break;
  }
  let response: Awaited<ReturnType<QqBotGroupOperationRequest>>;
  try {
    signal.throwIfAborted();
    const pending=Promise.resolve(request(path,method,signal,body));
    response=await new Promise((resolve,reject)=>{
      const abort=()=>reject(signal.reason);signal.addEventListener("abort",abort,{once:true});
      void pending.then(resolve,reject).finally(()=>signal.removeEventListener("abort",abort));
      if(signal.aborted)abort();
    });
  }
  catch { return failed("unknown",signal.aborted?"cancelled":"network"); }
  if (signal.aborted) return failed("unknown","cancelled");
  const {status}=response;const data=object(response.body);
  if (!Number.isInteger(status) || status<100 || status>599) return failed("unknown","protocol");
  const rawCode=data?.err_code??data?.code;const code=rawCode===undefined?undefined:Number(rawCode);
  if (code!==undefined && (!Number.isSafeInteger(code) || code<0)) return failed("unknown","protocol",status);
  if (status===408 || status>=500) return failed("unknown",status===408?"timeout":"server",status,code);
  if (status===401) return failed("rejected","authentication",status,code);
  if (status===403 || [11253,11254,11282,11264,40103011,40103012].includes(code??-1)) return failed("rejected","permission",status,code);
  if (status===429 || [22009,40034100].includes(code??-1)) return failed("rejected","rate-limit",status,code);
  if (status<200 || status>=300 || code!==undefined && code!==0) return failed("rejected","provider",status,code);
  if (status===201 || status===202) return failed("unknown","pending",status,code);
  if (input.type==="group.mute-members" || input.type==="group.approve-join") return emptyAck(response.body,status)?{status:"ok",data:response.body??null}:failed("unknown","protocol",status,code);
  if (!data) return failed("unknown","protocol",status,code);
  if (input.type==="group.set-blacklist" || input.type==="group.remove-members") {
    const failures=data.fail_openids;
    if (failures!==undefined && (!Array.isArray(failures) || !failures.every(id=>opaqueId(id)&&input.members.includes(id)) || new Set(failures).size!==failures.length)) return failed("unknown","protocol",status,code);
    if (input.type==="group.remove-members" && data.remove_members_result!=="success") return failed("unknown","protocol",status,code);
    if (input.type==="group.set-blacklist" && !Array.isArray(failures)) return failed("unknown","protocol",status,code);
    if (Array.isArray(failures) && failures.length === input.members.length) return failed("rejected","all-members-failed",status,code);
    if (Array.isArray(failures) && failures.length) return {status:"partial",data};
    return {status:"ok",data};
  }
  if (input.type==="group.info") {
    if (data.group_openid!==groupId || !text(data.group_name,1024) || !Number.isSafeInteger(data.group_member_num) || (data.group_member_num as number)<0) return failed("unknown","protocol",status,code);
  } else if (input.type==="group.bot-state" || input.type==="group.member") {
    if (!opaqueId(data.member_openid) || !role(data.member_role) || input.type==="group.member" && data.member_openid!==input.memberId ||
        data.bot!==undefined && typeof data.bot!=="boolean" || data.joined_at!==undefined && !timestamp(data.joined_at) ||
        input.type==="group.member" && data.username!==undefined && !text(data.username,1024,true) || input.type==="group.bot-state" && typeof data.allow_proactive_msg!=="boolean") return failed("unknown","protocol",status,code);
  } else if (input.type==="group.mute-status") {
    const global=object(data.global_rule);
    if (!global || !["none","always","schedule"].includes(String(global.mode)) || !Array.isArray(data.members) || data.members.length>10000 ||
        !data.members.every(item=>{const entry=object(item);return !!entry&&!!opaqueId(entry.member_openid)&&timestamp(entry.mute_expire_at);})) return failed("unknown","protocol",status,code);
  } else {
    const list=input.type==="group.join-requests"?data.list:data.users;
    if (!Array.isArray(list) || list.length>(input.type==="group.join-requests"?50:100) || !text(data.next_cursor,4096,true) ||
        !list.every(item=>{const entry=object(item);return !!entry&&!!opaqueId(entry.member_openid)&&text(entry.username,1024,true)&&
          (input.type!=="group.join-requests"||text(entry.join_request_id,4096));})) return failed("unknown","protocol",status,code);
  }
  return {status:"ok",data};
}
