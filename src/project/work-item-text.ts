/**
 * How `az` is asked for JSON: as one JSON string, whose characters are all ASCII. On Windows `az` writes a pipe in the ANSI code page and
 * drops every character outside ASCII from the whole answer, with exit code 0, when one of them (a \u2610) is not in it.
 */
export const azureJsonOutput=['--query','to_string(@)','--output','json'];
export function parseAzureJson(text:string):any{
  const value:unknown=JSON.parse(text);
  return typeof value==='string'?JSON.parse(value):value;
}

/** Plain text of an HTML fragment: tags removed until none remains, so `<<b>script>` cannot leave a tag behind. */
export function stripTags(html:string):string{
  let text=html;
  for(let before='';before!==text;){
    before=text;
    text=text.replace(/<[^>]*>/g,'');
  }
  return text;
}

const htmlEntities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
export const decodeEntities=(value:string)=>value.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi,(entity,decimal,hex,name)=>{
  if(name)return htmlEntities[name.toLowerCase()]!;
  const code=decimal?Number(decimal):parseInt(hex,16);
  return code>0&&code<=0x10ffff?String.fromCodePoint(code):entity;
});
/** The lines of a work item text without their formatting. */
export const workItemLines=(html:string)=>decodeEntities(stripTags(html.replace(/<li\b[^>]*>/gi,'\n- ').replace(/<br\s*\/?>|<\/?(?:div|p|ul|ol|li|h[1-6]|pre|table|tr|td|th|blockquote)\b[^>]*>|\r?\n/gi,'\n'))).split('\n');

/** An element of one of these names without another of them inside. */
const innermost=(names:string)=>new RegExp(`<(${names})\\b([^>]*)>((?:(?!</?(?:${names})\\b)[\\s\\S])*)</\\1>`,'gi');
/** Replaces elements from the inside out. */
export function replaceElements(html:string,names:string,replace:(content:string,name:string,attributes:string)=>string):string{
  const pattern=innermost(names);
  let text=html;
  for(let before='';before!==text;){
    before=text;
    text=text.replace(pattern,(_,name:string,attributes:string,content:string)=>replace(content,name.toLowerCase(),attributes));
  }
  return text;
}
const textLines=(html:string)=>html.replace(/<\/(?:div|p|h[1-6])>\s*/gi,'<br>').split('<br>').filter(line=>line.trim());
/** Markdown marks around text, with the spaces at its ends outside them. */
const marks=(mark:string)=>(content:string)=>content.trim()?content.replace(/^(\s*)([\s\S]*\S)(\s*)$/,(_,before,text,after)=>before+mark+text+mark+after):content;

/** A work item's HTML field as the Markdown an agent would read on GitHub: headings, lists, code, quotes and line breaks kept, links with their address, entities decoded. */
function plainHtml(html:string):string{
  let text=replaceElements(html,'pre',code=>'<br>```<br>'+code.replace(/<\/?code\b[^>]*>/gi,'').split(/\r?\n/).map(line=>line.trim()?line:'&#32;').join('<br>')+'<br>```<br>')
    .replace(/\r?\n/g,' ');
  text=replaceElements(text,'code',code=>'`'+code.trim()+'`');
  text=text.replace(/<(div|span) style="?display:\s*none;?"?>((?:(?!<)[\s\S])*)<\/\1>/gi,(_,element,marker:string)=>`<br>&lt;!-- ${marker.trim()} --&gt;<br>`);
  for(const [names,mark] of [['strong|b','**'],['em|i','_'],['del|s|strike','~~']] as const)text=replaceElements(text,names,marks(mark));
  text=text.replace(/<h([1-6])\b[^>]*>/gi,(_,level)=>'<br>'+'#'.repeat(Number(level))+' ')
    .replace(/<a\b[^>]*?\shref="([^"]*)"[^>]*>((?:(?!<a\b)[\s\S])*?)<\/a>/gi,(_,href,label)=>stripTags(label).trim()===href?href:`${label} (${href})`);
  text=replaceElements(text,'ul|ol',(items,kind,attributes)=>{
    let number=Number(/\bstart="?(\d+)/i.exec(attributes)?.[1]??1);
    return '<br>'+replaceElements(items.replace(/<\/li>\s+/gi,'</li>').trim(),'li',item=>(kind==='ol'?`${number++}. `:'- ')+textLines(item).join('<br>  ').trimStart()+'<br>')+'<br>';
  });
  text=replaceElements(text,'blockquote',quote=>'<br>'+textLines(quote).map(line=>'&gt; '+line.trimStart()).join('<br>')+'<br><br>');
  text=text.replace(/<\/t[dh]>\s*(?=<t[dh]\b)/gi,' | ').replace(/<li\b[^>]*>/gi,'- ')
    .replace(/<\/(?:p|h[1-6])>\s*/gi,'\n\n').replace(/<br\s*\/?>|<\/(?:div|li|tr|pre)>\s*/gi,'\n');
  return decodeEntities(stripTags(text)).replace(/(?<![ \t])[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}

export const azureAcceptanceField='Microsoft.VSTS.Common.AcceptanceCriteria';
/**
 * A work item text field as readable text. A field is HTML or Markdown, chosen per item. Only a read of a single item says which, so without
 * that a value with no HTML element is Markdown; Azure DevOps escapes `&` in both.
 */
export const workItemText=(value:string,format?:unknown):string=>typeof format==='string'&&format.toLowerCase()==='markdown'||
  !/<\/?(?:div|p|br|ul|ol|li|span|a|b|i|h[1-6]|table|pre|code|img)\b[^>]*>/i.test(value)?decodeEntities(value).trim():plainHtml(value);

/** Everything a work item says about the work: its description, a bug's repro steps, and its acceptance criteria. */
export function azureWorkItemBody(item:{fields?:Record<string,unknown>;multilineFieldsFormat?:Record<string,unknown>}):string{
  const read=(name:string)=>{
    const value=item.fields?.[name];
    return typeof value==='string'?workItemText(value,item.multilineFieldsFormat?.[name]):'';
  };
  const section=(title:string,text:string)=>text?`## ${title}\n\n${text}`:'';
  return [read('System.Description'),section('Repro steps',read('Microsoft.VSTS.TCM.ReproSteps')),
    section('Acceptance criteria',read(azureAcceptanceField))].filter(Boolean).join('\n\n')
    .replace(/^(?:- )?\u2610 /gm,'- [ ] ').replace(/^(?:- )?\u2611 /gm,'- [x] ');
}
