import { isIP } from "node:net";
import { opaqueId, isCustomButtonScheme, type QqBotButton, type QqBotConversation, type QqBotKeyboardPart,
  type QqBotMarkdownPart, type QqBotLinkCardPart } from "./protocol.ts";

export interface WireMarkdown { readonly content?: string; readonly custom_template_id?: string;
  readonly params?: readonly { readonly key: string; readonly values: readonly string[] }[] }
export interface WireLinkCard { readonly type: "tuwen"; readonly content: {
  readonly title: string; readonly description: string; readonly url: string; readonly pic_url: string;
} }
export function cardUrl(input: unknown): string | undefined {
  if (typeof input !== "string" || input.length > 1024 || input.trim() !== input || /[\p{Cc}\p{Cf}]/u.test(input)) return;
  const url = URL.parse(input);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.href.length > 1024 || !url.hostname.includes(".") ||
      isIP(url.hostname) || /(?:^|\.)(?:localhost|local|internal|test)$/iu.test(url.hostname)) return;
  return url.href;
}
export function linkCard(part: QqBotLinkCardPart): WireLinkCard | undefined {
  if (!bounded(part.title,50) || !bounded(part.description,200)) return;
  const url=cardUrl(part.url), image=cardUrl(part.imageUrl); if (!url || !image) return;
  return {type:"tuwen",content:{title:part.title,description:part.description,url,pic_url:image}};
}

export interface WireButton {
  readonly id: string;
  readonly group_id?: string;
  readonly render_data: { readonly label: string; readonly visited_label: string; readonly style: number };
  readonly action: { readonly type: number; readonly data: string;
    readonly permission: { readonly type: number; readonly specify_user_ids?: readonly string[]; readonly specify_role_ids?: readonly string[] };
    readonly enter?: boolean; readonly anchor?: 1; readonly modal?: { readonly content: string; readonly confirm_text?: string; readonly cancel_text?: string }; readonly reply?: boolean; readonly unsupport_tips: string };
}
export type WireKeyboard = { readonly id: string } | { readonly content: { readonly rows: readonly { readonly buttons: readonly WireButton[] }[] } };
const bounded = (value: unknown, limit: number) => typeof value === "string" && value.length > 0 && value.length <= limit && !value.includes("\0");
export function markdown(part: QqBotMarkdownPart): WireMarkdown | undefined {
  if ("content" in part) return bounded(part.content, 16_384) ? { content: part.content } : undefined;
  if (!opaqueId(part.templateId) || !Array.isArray(part.params) || part.params.length > 64) return;
  const keys = new Set<string>();
  const params = [];
  for (const param of part.params) {
    if (!param || !bounded(param.key, 128) || keys.has(param.key) || !Array.isArray(param.values) ||
        !param.values.length || param.values.length > 16 || !param.values.every((value: unknown) => bounded(value, 4096))) return;
    keys.add(param.key); params.push({ key: param.key, values: [...param.values] });
  }
  const result = { custom_template_id: part.templateId, params };
  return JSON.stringify(result).length <= 65_536 ? result : undefined;
}
function button(part: QqBotButton, conversation: QqBotConversation, schemes: readonly string[]): WireButton | undefined {
  if (!part || !opaqueId(part.id) || !bounded(part.label, 10) ||
      (part.visitedLabel !== undefined && !bounded(part.visitedLabel, 10)) ||
      (part.style !== undefined && ![0,1,3,4].includes(part.style)) || !part.action ||
      !bounded(part.action.data, 2048)) return;
  const { action } = part;
  if (part.groupId !== undefined && (!opaqueId(part.groupId) || action.type !== "callback")) return;
  const dialog = action.confirmation;
  if (dialog !== undefined && (!dialog || !bounded(dialog.content,40) ||
      /(?:[a-z][a-z0-9+.-]*:(?:\/\/|\S)|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}|\d+\.\d+\.\d+\.\d+)/iu.test(dialog.content) ||
      [dialog.confirmText,dialog.cancelText].some(value => value !== undefined && (typeof value !== "string" || value.length > 4 || /[\p{Cc}\p{Cf}]/u.test(value))))) return;
  const type = { url: 0, callback: 1, command: 2 }[action.type];
  if (type === undefined || (action.enter !== undefined && typeof action.enter !== "boolean") ||
      (action.reply !== undefined && typeof action.reply !== "boolean") ||
      (action.anchor !== undefined && (action.anchor !== 1 || action.type !== "command" || conversation.transportKind !== "c2c"))) return;
  if (action.type === "url") {
    const url = URL.parse(action.data);
    if (!url || url.username || url.password || action.data.trim() !== action.data || /[\p{Cc}\p{Cf}]/u.test(action.data)) return;
    if (!["https:", "http:"].includes(url.protocol)) {
      const scheme = url.protocol.slice(0, -1);
      if (!isCustomButtonScheme(scheme) || !schemes.includes(scheme) || !action.data.startsWith(scheme + "://") || !url.hostname) return;
    }
  }
  const permission = action.permission ?? { type: "all" };
  let wirePermission: WireButton["action"]["permission"];
  if (permission.type === "all" || permission.type === "admin") {
    if (permission.ids !== undefined) return;
    wirePermission = { type: permission.type === "all" ? 2 : 1 };
  } else if (permission.type === "users" || permission.type === "roles") {
    const ids = permission.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 25 || !ids.every(id => opaqueId(id)) ||
        new Set(ids).size !== ids.length || permission.type === "roles" && conversation.transportKind !== "guild") return;
    wirePermission = permission.type === "roles" ? { type: 3, specify_role_ids: [...ids] } : { type: 0, specify_user_ids: [...ids] };
  } else return;
  return { id: part.id, ...(part.groupId !== undefined && {group_id:part.groupId}), render_data: { label: part.label, visited_label: part.visitedLabel ?? part.label, style: part.style ?? 0 },
    action: { type, permission: wirePermission, data: action.data,
      ...(action.type === "command" && action.enter !== undefined && action.anchor === undefined && { enter: action.enter }),
      ...(action.anchor === 1 && { anchor: 1 as const }),
      ...(dialog && {modal:{content:dialog.content,...(dialog.confirmText!==undefined&&{confirm_text:dialog.confirmText}),...(dialog.cancelText!==undefined&&{cancel_text:dialog.cancelText})}}),
      ...(action.type === "command" && action.reply !== undefined && { reply: action.reply }),
      unsupport_tips: part.label } };
}
export function keyboard(part: QqBotKeyboardPart, conversation: QqBotConversation, schemes: readonly string[] = []): WireKeyboard | undefined {
  if ("id" in part) return opaqueId(part.id) ? { id: part.id } : undefined;
  if (!Array.isArray(part.rows) || !part.rows.length || part.rows.length > 5) return;
  const ids = new Set<string>(); const rows = [];
  for (const row of part.rows) {
    if (!row || !Array.isArray(row.buttons) || !row.buttons.length || row.buttons.length > 5) return;
    const buttons: WireButton[] = [];
    for (const item of row.buttons) {
      const value = button(item, conversation, schemes);
      if (!value || ids.has(value.id)) return;
      ids.add(value.id); buttons.push(value);
    }
    rows.push({ buttons });
  }
  return { content: { rows } };
}
