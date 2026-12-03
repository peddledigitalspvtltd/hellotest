import { useCurrentProject } from "@hellotest/platform/frontend/src/platform/hooks/useCurrentProject";
import { useEffect, useRef, useState } from "react";
import { CopyIcon, AddIcon, TrashIcon } from "@hellotest/platform/frontend/src/platform/components/AppIcons";
import { IconArrowUp, IconArrowDown } from "@tabler/icons-react";
import { joinAutomationInstructions, readAutomationInstructions } from "../lib/automationInstructions";
import { buildReadableAutomationInstructions, type AutomationReadableContext } from "../lib/automationReadableInstructions";

const clipboards = new Map<string,string[]>();

/** Source mode edits physical lines; instruction mode keeps complete JavaScript statements together. */
export function AutomationCodeLines({value,onChange,mode="source",context}: {value:string;onChange:(value:string)=>void;mode?:"source"|"instructions";context?:AutomationReadableContext}) {
  const [projectId] = useCurrentProject();
  const [showSource,setShowSource]=useState(false);
  const clipboardKey = `${projectId}:${mode}:${showSource ? "source" : "default"}`;
  const [clipboard,setClipboard]=useState(() => ({key:clipboardKey,lines:clipboards.get(clipboardKey) || [] as string[]}));
  const copied=clipboard.key===clipboardKey ? clipboard.lines : clipboards.get(clipboardKey) || [];
  const copy = (lines: string[]) => { clipboards.set(clipboardKey,lines); setClipboard({key:clipboardKey,lines}); };
  const [selected,setSelected]=useState<number[]>([]);
  const [document,setDocument]=useState(()=>readAutomationInstructions(value,{unwrapEntry:true}));
  const lastEmitted = useRef(value);
  const lastMode = useRef(mode);
  useEffect(()=>{
    if(value!==lastEmitted.current || mode!==lastMode.current){lastEmitted.current=value;lastMode.current=mode;setDocument(readAutomationInstructions(value,{unwrapEntry:true}));setSelected([]);setShowSource(false);}
  },[value,mode]);
  const instructions = mode === "instructions";
  const lines=instructions ? document.instructions.map(item=>item.source) : value.split("\n");
  const displaySource = !instructions || showSource;
  const readable = !displaySource ? buildReadableAutomationInstructions(joinAutomationInstructions(document),context) : [];
  let offset = document.prefix.length;
  const instructionRows = !displaySource ? document.instructions.map(({before,source},index) => {
    const previous = offset;
    offset += before.length+source.length+(index>0&&!/[\r\n]/.test(before)?1:0);
    return readable.filter(row => !row.sourceRange ? index===0 : row.sourceRange.start>=previous && row.sourceRange.start<offset);
  }) : [];
  const visible = lines.map((_,index)=>index).filter(index=>displaySource||instructionRows[index].length);
  const canOrganize = displaySource || (document.valid && visible.length === lines.length);
  const noun=instructions ? "instruction" : "code line";
  const plural=instructions ? "instructions" : "lines";
  const emit=(next: typeof document.instructions,clear=true)=>{
    const nextDocument={...document,instructions:next};setDocument(nextDocument);
    const text=joinAutomationInstructions(nextDocument);lastEmitted.current=text;onChange(text);if(clear)setSelected([]);
  };
  const commit=(next:string[])=>{const text=next.join("\n");lastEmitted.current=text;onChange(text);setSelected([]);};
  const insert=(at:number,content:string[])=>{
    if(instructions){const next=[...document.instructions];next.splice(at,0,...content.map(source=>({before:"\n",source})));emit(next);}
    else {const next=[...lines];next.splice(at,0,...content);commit(next);}
  };
  const move=(index:number,destination:number)=>{
    if(instructions){const next=[...document.instructions];[next[index],next[destination]]=[next[destination],next[index]];emit(next);}
    else {const next=[...lines];[next[index],next[destination]]=[next[destination],next[index]];commit(next);}
  };
  const edit=(index:number,source:string)=>{
    if(instructions)emit(document.instructions.map((item,at)=>at===index?{...item,source}:item),false);
    else {const next=[...lines];next[index]=source;const text=next.join("\n");lastEmitted.current=text;onChange(text);}
  };
  const remove=(index:number)=>instructions?emit(document.instructions.filter((_,at)=>at!==index)):commit(lines.filter((_,at)=>at!==index));
  return <section className={`automation-code-lines${instructions?" automation-instruction-editor":""}`} aria-label={instructions?(showSource?"Instruction source editor":"Instruction editor"):"Code line editor"}>
    <div className="automation-plan-actions">
      <button className="ghost-button compact" type="button" disabled={!canOrganize||!selected.length} onClick={()=>copy([...selected].sort((a,b)=>a-b).filter(index=>index<lines.length).map(index=>lines[index]))}><CopyIcon size={14}/>Copy selected {plural}</button>
      <button className="ghost-button compact" type="button" disabled={!canOrganize||!copied.length} onClick={()=>insert(selected.length?Math.max(...selected)+1:lines.length,copied)}>Paste {plural}</button>
      {displaySource ? <button className="ghost-button compact" type="button" onClick={()=>insert(selected.length?Math.max(...selected)+1:lines.length,[""])}><AddIcon size={14}/>Insert {instructions?"instruction":"line"}</button> : null}
      {instructions ? <button className="ghost-button compact" type="button" onClick={()=>{setSelected([]);setShowSource(current=>!current);}}>{showSource?"Return to Instructions":"Edit source"}</button> : null}
    </div>
    {instructions && !document.valid ? <p className="muted automation-instruction-draft-note">Complete the draft in Source to review its instructions.</p> : null}
    {instructions && document.framed ? <p className="muted automation-instruction-draft-note">Editing the entry's instructions. Imports, hooks and the surrounding wrapper are preserved.</p> : null}
    {!canOrganize && document.valid && visible.length ? <p className="muted automation-instruction-draft-note">Edit source to keep setup and dependent actions together.</p> : null}
    {!visible.length&&!displaySource ? <p className="muted">No business instructions in this section.</p> : null}
    {visible.map((index,position)=>{const line=lines[index];return <div className="automation-code-line" key={index}>
      <input aria-label={`Select ${noun} ${position+1}`} type="checkbox" checked={selected.includes(index)} disabled={!canOrganize} onChange={event=>setSelected(current=>event.target.checked?[...current,index]:current.filter(item=>item!==index))}/>
      <span className="automation-code-line-number">{position+1}</span>{displaySource
        ? <textarea aria-label={`${instructions?"Instruction":"Code line"} ${position+1}`} spellCheck={false} rows={Math.min(12,Math.max(1,line.split("\n").length))} value={line} onChange={event=>edit(index,event.target.value)}/>
        : <div className="automation-instruction-editor-preview" aria-label={`Instruction ${position+1}`}>{instructionRows[index].map((row,at)=><div key={at} style={{paddingInlineStart:row.depth*12}}>{row.text}</div>)}</div>}
      <div className="automation-code-line-actions">
        <button type="button" aria-label={`Copy ${noun} ${position+1}`} disabled={!canOrganize} onClick={()=>copy([line])}><CopyIcon size={14}/></button>
        <button type="button" aria-label={`Paste after ${noun} ${position+1}`} disabled={!canOrganize||!copied.length} onClick={()=>insert(index+1,copied)}><AddIcon size={14}/></button>
        <button type="button" aria-label={`Move ${noun} ${position+1} up`} disabled={!canOrganize||!position} onClick={()=>move(index,visible[position-1])}><IconArrowUp size={14}/></button>
        <button type="button" aria-label={`Move ${noun} ${position+1} down`} disabled={!canOrganize||position===visible.length-1} onClick={()=>move(index,visible[position+1])}><IconArrowDown size={14}/></button>
        <button type="button" aria-label={`Remove ${noun} ${position+1}`} disabled={!canOrganize} onClick={()=>remove(index)}><TrashIcon size={14}/></button>
      </div>
    </div>;})}
    <small>{instructions?"Each row keeps a complete statement or block together. Save to apply changes.":"Line operations edit source literally. Save automation to apply the changes."}</small>
  </section>;
}
