import {cardUrl} from "./rich-content.ts";
import type {QqBotConfig,QqBotConversation,QqBotOutgoingPart,QqBotMedia} from "./protocol.ts";

export interface QqBotMediaHelpers {
  readonly publishFile?: (part:{readonly type:QqBotMedia;readonly bytes:Uint8Array;readonly name:string},signal:AbortSignal)=>Promise<string|{url:string;width?:number;height?:number}>;
  readonly transformAudio?: (bytes:Uint8Array,signal:AbortSignal)=>Promise<Uint8Array>;
  readonly compressImage?: (bytes:Uint8Array,maxBytes:number,signal:AbortSignal)=>Promise<Uint8Array>;
  readonly qrCode?: (url:string,signal:AbortSignal)=>Promise<Uint8Array>;
}
/** Expands local nodes; raw is a typed envelope, never an unrestricted provider request. */
export function flattenParts(parts:readonly QqBotOutgoingPart[],depth=0):QqBotOutgoingPart[]{
  if(depth>8||!Array.isArray(parts)||parts.length>128)throw new Error("QQBot message nesting exceeds limit");
  const result:QqBotOutgoingPart[]=[];
  for(const part of parts){
    if(!part||typeof part!=="object")throw new Error("Invalid QQBot message part");
    if(part.type==="node"){
      if(!Array.isArray(part.messages)||part.messages.length>100)throw new Error("Invalid QQBot node");
      for(const message of part.messages)result.push(...flattenParts(message,depth+1));
    }else if(part.type==="raw")result.push(...flattenParts(part.parts,depth+1));
    else result.push(part);
    if(result.length>128)throw new Error("QQBot message exceeds limit");
  }
  return result;
}
const mdText=(text:string)=>text.replaceAll("@","@\u200b").replaceAll("<qqbot-","&lt;qqbot-");
export async function prepareQqBotParts(config:QqBotConfig,helpers:QqBotMediaHelpers,conversation:QqBotConversation,parts:readonly QqBotOutgoingPart[],signal:AbortSignal):Promise<QqBotOutgoingPart[]>{
  const flat=flattenParts(parts),result:QqBotOutgoingPart[]=[];
  const guild=conversation.transportKind==="guild"||conversation.transportKind==="dm";
  const auto=config.markdown&&config.markdown.mode!=="legacy"&&!flat.some(part=>part.type==="audio"||part.type==="video"||part.type==="face"||part.type==="markdown"||part.type==="ark"||part.type==="embed"||part.type==="link-card");
  let content="";
  const publish=async(part:Extract<QqBotOutgoingPart,{bytes:Uint8Array}>)=>{
    if(!helpers.publishFile)throw new Error("QQBot public file publisher unavailable");
    const published=await helpers.publishFile(part,signal),url=cardUrl(typeof published==="string"?published:published.url);
    if(!url)throw new Error("QQBot publisher returned invalid public URL");
    return {url,...(typeof published==="object"?{width:published.width,height:published.height}:{})};
  };
  for(let part of flat){
    signal.throwIfAborted();
    if("bytes" in part){
      if(!(part.bytes instanceof Uint8Array)||part.bytes.length>64*1024*1024)throw new Error("Invalid QQBot media");
      if(part.type==="image"&&config.imageMaxBytes&&part.bytes.length>config.imageMaxBytes){
        if(!helpers.compressImage)throw new Error("QQBot image converter unavailable");
        part={...part,bytes:await helpers.compressImage(part.bytes,config.imageMaxBytes,signal)};
        if(part.bytes.length>config.imageMaxBytes)throw new Error("QQBot compressed image exceeds limit");
      }
      if(part.type==="audio"&&!guild&&helpers.transformAudio)part={...part,bytes:await helpers.transformAudio(part.bytes,signal)};
      if(guild&&part.type!=="image"||auto&&(part.type==="image"||part.type==="file")){
        const file=await publish(part);
        if(auto){
          const dimensions=Number.isSafeInteger(file.width)&&file.width!>0&&Number.isSafeInteger(file.height)&&file.height!>0?` #${file.width}px #${file.height}px`:"";
          content+=part.type==="image"?`![image${dimensions}](${file.url})\n`:`${file.url}\n`;
        }else result.push({type:"text",text:file.url});
        continue;
      }
    }
    if(part.type==="text"&&config.urlToQr&&helpers.qrCode&&!auto){
      let position=0;
      for(const match of part.text.matchAll(/https:\/\/[^\s<>]+/gu)){
        if(!cardUrl(match[0]))continue;
        result.push({type:"text",text:part.text.slice(position,match.index)+"[链接（扫码查看）]"},{type:"image",bytes:await helpers.qrCode(match[0],signal),name:"link-qr.png"});
        position=match.index!+match[0].length;
      }
      if(position){if(position<part.text.length)result.push({type:"text",text:part.text.slice(position)});continue;}
    }
    if(auto&&part.type==="text"){content+=mdText(part.text);continue;}
    if(auto&&part.type==="mention"){
      if(part.id==="all")throw new Error("QQBot automatic Markdown cannot grant everyone mention");
      if(!/^[a-zA-Z0-9_-]{1,128}$/u.test(part.id))throw new Error("Invalid QQBot mention");
      content+=`<qqbot-at-user id="${part.id}" />`;continue;
    }
    if(auto&&config.markdown?.mode==="inline"&&part.type==="keyboard"&&"rows" in part){
      for(const row of part.rows)for(const button of row.buttons){
        if(button.action.type!=="url"||!cardUrl(button.action.data))throw new Error("QQBot inline buttons require public URL");
        content+=`\n[${button.label.replace(/[\[\]]/gu,"")}](${button.action.data})`;
      }
      continue;
    }
    result.push(part);
  }
  if(auto){
    if(result.some(part=>"bytes" in part))throw new Error("QQBot Markdown and binary media need separate messages");
    if(config.markdown?.mode==="template")result.unshift({type:"markdown",templateId:config.markdown.templateId!,params:[{key:config.markdown.textKey??"text",values:[content||" "]}]});
    else result.unshift({type:"markdown",content:content||" "});
  }
  signal.throwIfAborted();return result;
}
