// Adapts Utopia's fixed internal tool contract to NVIDIA's OpenAI-compatible
// Mistral endpoint. Keys are kept by callers in an environment secret or OS key store.
const cleanText=value=>typeof value==='string'?value:'';
export function toMistralRequest(request){
 const calls=new Map(),messages=[];
 if(cleanText(request.system))messages.push({role:'system',content:request.system});
 for(const message of request.messages||[]){
  if(typeof message.content==='string'){messages.push({role:message.role==='assistant'?'assistant':'user',content:message.content});continue;}
  if(!Array.isArray(message.content))continue;
  const text=message.content.filter(block=>block?.type==='text').map(block=>cleanText(block.text)).filter(Boolean).join('\n\n');
  const toolCalls=message.content.filter(block=>block?.type==='tool_use').map(block=>{const id=cleanText(block.id)||crypto.randomUUID();calls.set(id,block.name);return {id,type:'function',function:{name:block.name,arguments:JSON.stringify(block.input&&typeof block.input==='object'?block.input:{})}};});
  if(text||toolCalls.length)messages.push({role:message.role==='assistant'?'assistant':'user',...(text?{content:text}:{content:null}),...(toolCalls.length?{tool_calls:toolCalls}:{})});
  for(const block of message.content.filter(block=>block?.type==='tool_result'))messages.push({role:'tool',tool_call_id:block.tool_use_id||crypto.randomUUID(),content:cleanText(block.content)||JSON.stringify({error:'No tool output'})});
 }
 const tools=Array.isArray(request.tools)&&request.tools.length?request.tools.map(tool=>({type:'function',function:{name:tool.name,description:cleanText(tool.description),parameters:tool.input_schema||{type:'object',properties:{}}}})):undefined;
 const choice=request.tool_choice?.type==='none'?'none':request.tool_choice?.type==='tool'?{type:'function',function:{name:request.tool_choice.name}}:request.tool_choice?.type==='any'?'required':'auto';
 const model=cleanText(request.model)||'nvidia/nemotron-3.5-bolt-e4b';
 const nemotronNoThink=/nemotron/i.test(model)&&request.thinking!==true;
 return {model,messages,max_tokens:Math.max(1,Math.min(4096,Number(request.max_tokens)||2048)),temperature:0.35,...(nemotronNoThink?{chat_template_kwargs:{enable_thinking:false}}:{}),...(tools?{tools}:{}),...(tools?{tool_choice:choice}:{}),...(request.disable_parallel_tool_use?{parallel_tool_calls:false}:{})};
}
export function fromMistralResponse(response){
 const choice=response?.choices?.[0]||{},message=choice.message||{},blocks=[];
 if(cleanText(message.content))blocks.push({type:'text',text:message.content});
 for(const call of message.tool_calls||[]){let input={};try{input=JSON.parse(call?.function?.arguments||'{}')}catch{}if(call?.function?.name)blocks.push({type:'tool_use',id:cleanText(call.id)||crypto.randomUUID(),name:call.function.name,input:input&&typeof input==='object'?input:{}});}
 return {content:blocks,stop_reason:choice.finish_reason==='length'?'max_tokens':blocks.some(block=>block.type==='tool_use')?'tool_use':'end_turn',usage:{input_tokens:Number(response?.usage?.prompt_tokens)||0,output_tokens:Number(response?.usage?.completion_tokens)||0}};
}
