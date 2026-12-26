import {Marked} from 'marked';

const escape=(text:string)=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');

/** Crucible's own marker lines, which GitHub hides as HTML comments. Azure DevOps removes a comment, and keeps an element that is not displayed. */
const hidden=(comment:string,element:string)=>`<${element} style="display:none">${escape(comment.slice(4,-3).trim())}</${element}>`;

/** Where the links of a text lead: a work item by its number and, when origin is in Azure Repos, a commit. */
export interface WorkItemLinks {workItem(id:string):string;commit?(sha:string):string|undefined}

const converter=(links:WorkItemLinks)=>{
  const link=(url:string,label:string)=>/^(?:https?|mailto):/i.test(url)?`<a href="${escape(url)}">${label}</a>`:label+(label===escape(url)?'':` (${escape(url)})`);
  let inLink=false;
  return new Marked({gfm:true,breaks:true,renderer:{
    // An unclosed comment runs on to the end of the next one: only a whole comment is hidden, the rest stays visible.
    html:({text,block})=>text.split(/(<!--(?:(?!<!--)[\s\S])*?-->)/).map(part=>/^<!--[\s\S]*-->$/.test(part)?hidden(part,block?'div':'span')
      :!block?escape(part):part.trim()?`<p>${escape(part.trim()).replaceAll('\n','<br>')}</p>`:'').join(''),
    code:({text})=>`<pre><code>${escape(text)}</code></pre>\n`,
    codespan:({text})=>`<code>${escape(text)}</code>`,
    checkbox:({checked})=>checked?'\u2611 ':'\u2610 ',
    // As on GitHub, a picture stays where it is; its text leads there.
    image:({href,text})=>inLink?escape(text||href):link(href,escape(text||href)),
    link({href,tokens}){
      inLink=true;
      try{return link(href,this.parser.parseInline(tokens));}finally{inLink=false;}
    },
    text(token){
      if('tokens' in token&&token.tokens)return this.parser.parseInline(token.tokens);
      // An entity such as &lt; is already HTML; only those Crucible can read back stay one.
      const text=token.text.replace(/&(?!(?:#\d+|#x[\da-f]+|amp|lt|gt|quot|apos|nbsp);)/gi,'&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
      return inLink?text:text
        .replace(/(?<![\w&/])AB#(\d+)\b/g,(label,id)=>link(links.workItem(id),label))
        .replace(/(?<![\w/-])[\da-f]{40}(?![\w-])/g,sha=>{const url=links.commit?.(sha);return url?link(url,sha.slice(0,8)):sha;});
    },
  }});
};

/**
 * Markdown as the HTML of a work item field or comment, shown as GitHub shows an issue. Azure DevOps takes Markdown too, but it cuts text at a `<`
 * and shows `&`, `<` and quotes in code as entities (#933), so Crucible sends HTML. HTML in the text stays visible as text.
 */
export const workItemHtml=(markdown:string,links:WorkItemLinks):string=>converter(links).parse(markdown.replaceAll('\r\n','\n'),{async:false}).trim();
/** The same for a text that is one paragraph or list item. */
export const workItemInlineHtml=(markdown:string,links:WorkItemLinks):string=>converter(links).parseInline(markdown,{async:false}).trim();

/** A title has no formatting in Azure DevOps, so its code marks go, as GitHub shows a title. */
export const workItemTitle=(title:string)=>title.replace(/(`+)(?=\S)(.*?\S)\1/g,'$2');
