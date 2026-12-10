import {spawnSync} from 'node:child_process';
import {lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join,resolve} from 'node:path';
import {writeTargetInside,ReadScopeError,type ReadScope} from './mvp-read-scope.ts';
import {checkPowerShellCommand,EarlierPackageWriteError,isPackageFile,type GitReadBinding,type ShellToken} from './mvp-read-shell.ts';

// The inbox parser handles here-strings, cmdlet argument mode and quoting. It
// receives the worker text on stdin and returns syntax only. No shell profiles,
// repository code or worker expressions run in this process.
const parser = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$tokens = $null
$errors = $null
$root = [System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(), [ref]$tokens, [ref]$errors)
if ($errors.Count -or $root.FindAll({param($n) $true}, $true).Count -gt 1024) { exit 1 }
function Describe($node) {
 if ($null -eq $node) { return }
 $result = @{ kind = $node.GetType().Name }
 switch ($result.kind) {
  ScriptBlockAst {
   if ($node.BeginBlock -or $node.ProcessBlock -or $node.DynamicParamBlock -or
       $node.UsingStatements.Count -or $node.Attributes.Count) { throw 'Unsupported block' }
   if ($node.ParamBlock) {
    $param = $node.ParamBlock.Parameters
    if ($node.ParamBlock.Attributes.Count -or $param.Count -ne 1 -or $param[0].Attributes.Count -or
        $param[0].DefaultValue) { throw 'Unsupported parameters' }
    $result.value = $param[0].Name.VariablePath.UserPath
   }
   $result.children = @(Describe $node.EndBlock)
  }
  { $_ -in 'NamedBlockAst','StatementBlockAst' } {
   if ($node.Traps.Count) { throw 'Unsupported trap' }
   $result.children = @($node.Statements | ForEach-Object { Describe $_ })
  }
  PipelineAst {
   if ($node.Background) { throw 'Unsupported background pipeline' }
   $result.children = @($node.PipelineElements | ForEach-Object { Describe $_ })
  }
  CommandAst {
   $result.value = [string]$node.InvocationOperator
   $result.children = @($node.CommandElements | ForEach-Object { Describe $_ })
   $result.redirects = @($node.Redirections | ForEach-Object { Describe $_ })
  }
  CommandParameterAst {
   if ($node.Argument) { throw 'Unsupported attached parameter' }
   $result.value = $node.Extent.Text
  }
  FileRedirectionAst {
   $result.children = @(Describe $node.Location)
  }
  MergingRedirectionAst {
   $result.value = [string]$node.ToStream
  }
  StringConstantExpressionAst {
   $result.value = $node.Value
   $result.tag = [string]$node.StringConstantType
  }
  ExpandableStringExpressionAst {
   $result.value = $node.Value
   $result.children = @($node.NestedExpressions | ForEach-Object { Describe $_ })
   $result.tag = [string]$node.StringConstantType
  }
  VariableExpressionAst {
   if ($node.Splatted) { throw 'Unsupported splat' }
   $result.value = $node.VariablePath.UserPath
  }
  ConstantExpressionAst { $result.value = [string]$node.Value }
  CommandExpressionAst {
   if ($node.Redirections.Count) { throw 'Unsupported expression redirection' }
   $result.children = @(Describe $node.Expression)
  }
  ParenExpressionAst { $result.children = @(Describe $node.Pipeline) }
  SubExpressionAst { $result.children = @(Describe $node.SubExpression) }
  AssignmentStatementAst {
   $result.value = [string]$node.Operator
   $result.children = @((Describe $node.Left), (Describe $node.Right))
  }
  BinaryExpressionAst {
   $result.value = [string]$node.Operator
   $result.children = @((Describe $node.Left), (Describe $node.Right))
  }
  ArrayLiteralAst { $result.children = @($node.Elements | ForEach-Object { Describe $_ }) }
  UnaryExpressionAst {
   $result.value = [string]$node.TokenKind
   $result.children = @(Describe $node.Child)
  }
  TypeExpressionAst { $result.value = $node.TypeName.FullName }
  ConvertExpressionAst {
   $result.value = $node.Type.TypeName.FullName
   $result.children = @(Describe $node.Child)
  }
  ScriptBlockExpressionAst { $result.children = @(Describe $node.ScriptBlock) }
  { $_ -in 'InvokeMemberExpressionAst','MemberExpressionAst' } {
   $result.tag = if ($node.Static) { 'static' } else { 'instance' }
   $result.children = @((Describe $node.Expression), (Describe $node.Member))
   $result.children += @($node.Arguments | Where-Object { $_ } | ForEach-Object { Describe $_ })
  }
  IndexExpressionAst { $result.children = @((Describe $node.Target), (Describe $node.Index)) }
  IfStatementAst {
   $result.children = @($node.Clauses | ForEach-Object { (Describe $_.Item1); (Describe $_.Item2) })
   if ($node.ElseClause) { $result.children += @(Describe $node.ElseClause) }
  }
  ThrowStatementAst { $result.children = @(Describe $node.Pipeline) }
  ExitStatementAst { $result.children = @(Describe $node.Pipeline) }
 }
 return $result
}
Describe $root | ConvertTo-Json -Compress -Depth 70
`;
const parserCommand=Buffer.from(parser,'utf16le').toString('base64');

type Syntax={kind:string;value?:string;tag?:string;children?:Syntax[];redirects?:Syntax[]};
type Text={text:string;temp?:true;numeric?:true};
const dynamicText=Symbol('PowerShell text');
type Value=Text|typeof dynamicText|undefined;
const isText=(value:Value)=>value===dynamicText||value!==undefined&&!value.numeric;
const childNodes=(node:Syntax)=>node.children??[];
const quoted=(node:Syntax)=>node.tag!==undefined&&node.tag!=='BareWord';
const variable=(node:Syntax|undefined)=>node?.kind==='VariableExpressionAst'?node.value?.toLowerCase():undefined;
const localVariable=/^(?!ps|.*preference$)[a-z_][a-z_0-9]*$/i;
const absoluteLocalPath=/^[a-z]:[\\/]/i;
const expressionOperators=new Set(['Plus','Minus','DotDot','Ireplace','Creplace','Ieq','Ine','Igt','Ilt','Ige','Ile',
 'Ceq','Cne','Cgt','Clt','Cge','Cle','And','Or','Join','Format','Ilike','Imatch']);
const stringEdits=new Set(['replace','substring','insert','remove']);
const unsupported=()=>{throw Error('Unproven PowerShell write');};
// Variables that choose executables, modules, configuration or file locations keep their inherited values.
const protectedEnvironment=/^(?:path|pathext|comspec|psmodulepath|node_options|node_path|temp|tmp|tmpdir|home|homedrive|homepath|userprofile|appdata|localappdata|programdata|systemroot|windir|(?:npm_config|git|xdg|crucible_read)_\w*)$/i;

function parse(script:string):Syntax|undefined{
 // Module and assembly directives can influence parsing and type resolution.
 if(process.platform!=='win32'||script.length>24_000||/\busing\b|#requires\b/i.test(script))return;
 const executable=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const result=spawnSync(executable,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',parserCommand],
  {input:script,encoding:'utf8',timeout:4500,maxBuffer:512*1024,windowsHide:true});
 if(result.status===0)return JSON.parse(result.stdout.replace(/^\uFEFF/,''));
}

/** Recognize PowerShell edits and redirections only when every statement has a known effect. */
export function checkScopedPowerShell(scope:ReadScope,cwd:string,script:string,git?:GitReadBinding,
 onDenial?:(error:ReadScopeError)=>void):'read'|'write'|undefined{
 // Ordinary Git and test commands use the in-process shell parser.
 if(!/[\r\n$>]|=\s*['"]|^\s*&\s*['"]|\b(?:new-item|set-content|remove-item)\b|::\s*writealltext\b/i.test(script))return;
 let wrote=false,redirected=false,checked=false;
 const packageFiles={changed:false,onDenial};
 const bindings=new Map<string,Value>();
 const absoluteTemp=tmpdir();
 const pathValue=(value:Value):Text=>typeof value==='object'?value:unsupported();
 const writePath=(value:Value,staticFile=false)=>{
  const {text,temp}=pathValue(value);
  if(staticFile&&temp)return unsupported();
  const absolute=absoluteLocalPath.test(text);
  if(temp||staticFile&&absolute&&!writeTargetInside(scope.assignedCwd,cwd,text)){
   if(temp&&basename(text)!==text||!writeTargetInside(absoluteTemp,absoluteTemp,text))return unsupported();
   const stat=lstatSync(resolve(absoluteTemp,text),{throwIfNoEntry:false});
   if(stat?.isSymbolicLink()||stat&&(!stat.isFile()||stat.nlink!==1))return unsupported();
  }else{
   const target=scope.target(cwd,text,'git-path');
   if(!writeTargetInside(scope.assignedCwd,cwd,text))return unsupported();
   // .NET uses the process current directory, which can differ from the shell location.
   if(staticFile&&!absolute){
    if(!onDenial)return unsupported();
    onDenial(new ReadScopeError(text,'must use an absolute destination for a .NET file write'));
   }
   if(isPackageFile(target))packageFiles.changed=true;
  }
  if(isPackageFile(text))packageFiles.changed=true;
  wrote=true;
 };
 const readPath=(value:Value)=>scope.target(cwd,pathValue(value).text);

 function expression(node:Syntax|undefined,nested=false):Value{
  if(!node)return unsupported();
  const children=childNodes(node),[first,second,...rest]=children;
  switch(node.kind){
   case 'StringConstantExpressionAst': return {text:node.value!};
   case 'ConstantExpressionAst': return {text:node.value!,numeric:true};
   case 'ExpandableStringExpressionAst':
    children.forEach(item=>expression(item,true));
    return children.length?dynamicText:{text:node.value!};
   case 'VariableExpressionAst':{
    const name=variable(node)!;
    if(['lastexitcode','false','true','null'].includes(name))return;
    if(!bindings.has(name))return unsupported();
    return bindings.get(name);
   }
   case 'BinaryExpressionAst':{
    if(!expressionOperators.has(node.value!))return unsupported();
    const left=expression(first,true),right=expression(second,true);
    if(['Ireplace','Creplace','Join','Format'].includes(node.value!)||node.value==='Plus'&&isText(left)&&isText(right))
     return dynamicText;
    return;
   }
   case 'UnaryExpressionAst':
    if(!['Not','Exclaim','Minus','Plus'].includes(node.value!))return unsupported();
    expression(first,true);return;
   case 'ArrayLiteralAst':
    children.forEach(item=>expression(item,true));return;
   case 'IndexExpressionAst':
    expression(first,true);expression(second,true);return;
   case 'ParenExpressionAst':
   case 'SubExpressionAst':
   case 'CommandExpressionAst': return expression(first,true);
   case 'StatementBlockAst':
    if(children.length!==1)return unsupported();
    return expression(first,true);
   case 'PipelineAst': return pipeline(children,true);
   case 'MemberExpressionAst':
    if(node.tag!=='instance'||second?.kind!=='StringConstantExpressionAst'||
     !['linenumber','length','count','groups','value'].includes(second.value?.toLowerCase()??''))return unsupported();
    expression(first,true);return;
   case 'InvokeMemberExpressionAst':{
    const method=second?.value?.toLowerCase(),type=first?.value?.toLowerCase();
    if(second?.kind!=='StringConstantExpressionAst')return unsupported();
    const editsText=stringEdits.has(method??'');
    if(node.tag==='instance'&&(editsText||['contains','trimend','indexof'].includes(method??''))){
     const textReceiver=isText(expression(first,true));
     if((editsText||method==='indexof')&&!textReceiver)return unsupported();
     rest.forEach(item=>expression(item,true));
     return textReceiver&&(editsText||method==='trimend')?dynamicText:undefined;
    }
    if(node.tag!=='static'||first?.kind!=='TypeExpressionAst')return unsupported();
    if(type==='array'&&method==='indexof'){
     rest.forEach(item=>expression(item,true));return;
    }
    if(type==='array'&&method==='findindex'&&rest.length===2){
     expression(rest[0],true);
     const predicate=rest[1]!;
     if(predicate.kind!=='ConvertExpressionAst'||predicate.value?.toLowerCase()!=='predicate[string]')return unsupported();
     callback(childNodes(predicate)[0]);return;
    }
    if(['regex','system.text.regularexpressions.regex'].includes(type??'')&&method==='replace'&&
     (rest.length===3||rest.length===4&&rest[3]?.kind==='StringConstantExpressionAst'&&rest[3].value==='Singleline')){
     expression(rest[0],true);expression(rest[1],true);
     if(rest[2]?.kind==='ScriptBlockExpressionAst')callback(rest[2]);
     else if(!isText(expression(rest[2],true)))return unsupported();
     return dynamicText;
    }
    if(['io.file','system.io.file'].includes(type??'')&&method==='readalltext'&&rest.length===1){
     readPath(expression(rest[0],true));return dynamicText;
    }
    if(!nested&&['io.file','system.io.file'].includes(type??'')&&method==='writealltext'&&(rest.length===2||rest.length===3)){
     const encoding=rest[2];
     if(encoding){
      const [encodingType,constructor,flag]=childNodes(encoding);
      if(encoding.kind!=='InvokeMemberExpressionAst'||encoding.tag!=='static'||encodingType?.kind!=='TypeExpressionAst'||
       !/^(?:system\.)?text\.utf8encoding$/i.test(encodingType.value??'')||constructor?.value?.toLowerCase()!=='new'||
       variable(flag)!=='false'||childNodes(encoding).length!==3)return unsupported();
     }
     expression(rest[1],true);writePath(expression(rest[0],true),true);return;
    }
    return unsupported();
   }
   default:return unsupported();
  }
 }

 function callback(node:Syntax|undefined){
  if(node?.kind!=='ScriptBlockExpressionAst')return unsupported();
  const body=childNodes(node)[0],name=body?.value?.toLowerCase();
  if(body?.kind!=='ScriptBlockAst'||!name||!localVariable.test(name))return unsupported();
  const previous=new Map(bindings);
  bindings.set(name,undefined);
  try{childNodes(body).forEach(statement=>visit(statement,true));}
  finally{
   bindings.clear();
   for(const [key,value] of previous)bindings.set(key,value);
  }
 }

 function patch(text:string){
  const lines=text.split(/\r?\n/);
  if(lines.shift()!=='*** Begin Patch'||!/^\*\*\* End Patch\s*$/.test(lines.pop()??''))return unsupported();
  let files=0;
  for(const line of lines){
   const target=/^\*\*\* (?:Add File|Update File|Delete File|Move to): (\S(?:.*\S)?)$/.exec(line)?.[1];
   if(target){writePath({text:target});files++;continue;}
   if(!files||!(/^[ +\-]|^@@(?: |$)/.test(line)||line==='*** End of File'))return unsupported();
  }
  if(!files)return unsupported();
 }

 function command(node:Syntax,nested:boolean,previous?:{value?:Value}):Value{
  const [head,...args]=childNodes(node),name=head?.value?.toLowerCase();
  if(head?.kind!=='StringConstantExpressionAst'||!name||!['Unknown','Ampersand'].includes(node.value!))return unsupported();
  if(node.value==='Ampersand'&&!quoted(head))return unsupported();
  const val=(arg:Syntax|undefined)=>expression(arg,true);
  const token=(arg:Syntax):ShellToken=>{
   if(arg.kind==='CommandParameterAst')return {value:arg.value!,quoted:false};
   const value=pathValue(val(arg));
   // Native programs receive scalar literals only.
   if(arg.kind!=='StringConstantExpressionAst'&&arg.kind!=='ExpandableStringExpressionAst')return unsupported();
   return {value:value.text,quoted:quoted(arg)};
  };
  const options=new Set<string>();
  const isParam=(arg:Syntax)=>arg.kind==='CommandParameterAst';
  const positional:Syntax[]=[];
  const earlierPackageWrite=packageFiles.changed;
  // Validate redirections before any command-specific branch can return.
  for(const redirect of node.redirects??[]){
   if(nested)return unsupported();
   if(redirect.kind==='FileRedirectionAst'){
    const target=childNodes(redirect)[0];
    if(variable(target)==='null'){redirected=true;continue;}
    if(target?.kind!=='StringConstantExpressionAst'||/[\[\]]/.test(target.value??''))return unsupported();
    writePath(val(target));
   }else if(redirect.kind!=='MergingRedirectionAst'||redirect.value!=='Output')return unsupported();
   else redirected=true;
  }
  if(name==='join-path'&&!previous&&args.length===2&&args[1]?.kind==='StringConstantExpressionAst'){
   const [base,child]=args,leaf=child.value!;
   if(variable(base)==='env:temp')return {text:leaf,temp:true};
   if(base?.kind==='StringConstantExpressionAst'&&absoluteLocalPath.test(base.value!)&&!/^[\\/]/.test(leaf)){
    scope.target(cwd,base.value!,'workdir');
    const text=base.value!.replace(/[\\/]$/,'')+'\\'+leaf;
    if(writeTargetInside(scope.assignedCwd,cwd,text))return {text};
   }
   return unsupported();
  }
  if(name==='apply_patch'){
   if(nested||node.redirects?.length||args.length!==(previous?0:1))return unsupported();
   patch(pathValue(previous?previous.value:val(args[0])).text);return;
  }
  if(['set-content','remove-item','new-item'].includes(name)){
   if(nested||node.redirects?.length)return unsupported();
   const switches=name==='set-content'?['-nonewline']:['-force'];
   const parameters=name==='set-content'?['-path','-literalpath','-value','-encoding']:
    name==='new-item'?['-path','-itemtype']:['-path','-literalpath','-erroraction'];
   const values=new Map<string,Syntax>();
   for(let index=0;index<args.length;index++){
    const arg=args[index]!;
    if(!isParam(arg)){positional.push(arg);continue;}
    const option=arg.value!.toLowerCase();
    if(options.has(option))return unsupported();
    options.add(option);
    if(switches.includes(option))continue;
    const next=args[++index];
    if(!parameters.includes(option)||!next||isParam(next))return unsupported();
    values.set(option,next);
   }
   if(values.has('-literalpath')&&values.has('-path'))return unsupported();
   const pathArg=values.get('-literalpath')??values.get('-path')??positional.shift();
   const target=pathValue(val(pathArg));
   if(!values.has('-literalpath')&&/[\[\]]/.test(target.text))return unsupported();
   if(name==='set-content'){
    const content=values.get('-value')??positional.shift();
    if(content)val(content);
    if(Boolean(content)===Boolean(previous)||values.has('-encoding')&&
     !/^(?:utf8|utf8bom|utf8nobom|ascii)$/i.test(pathValue(val(values.get('-encoding'))).text))return unsupported();
   }else if(previous||name==='new-item'&&pathValue(val(values.get('-itemtype'))).text.toLowerCase()!=='directory'||
    values.has('-erroraction')&&!/^(?:stop|silentlycontinue)$/i.test(pathValue(val(values.get('-erroraction'))).text))return unsupported();
   if(positional.length)return unsupported();
   if(name==='remove-item'&&lstatSync(resolve(target.temp?absoluteTemp:cwd,target.text),{throwIfNoEntry:false})?.isDirectory())
    return unsupported();
   writePath(target);return;
  }
  if(previous){
   if(name==='out-null'&&!args.length&&!node.redirects?.length)return;
   if(name==='select-object'&&!node.redirects?.length&&args.length&&args.length%2===0&&
    args.every((arg,index)=>index%2===0?isParam(arg)&&/^-(?:skip|first|last)$/i.test(arg.value!):
     (arg.kind==='ConstantExpressionAst'&&/^\d+$/.test(arg.value!)||
      arg.kind==='ParenExpressionAst'||arg.kind==='VariableExpressionAst'))){
    args.filter((_,index)=>index%2===1).forEach(val);return;
   }
   return unsupported();
  }
  const outcome=checkPowerShellCommand(scope,cwd,[{value:head.value!,quoted:quoted(head)},...args.map(arg=>{
   if(variable(arg)!==undefined&&['get-content','select-string'].includes(name)){
    const value=pathValue(val(arg));
    if(value.temp||value.text.startsWith('-'))return unsupported();
    return {value:value.text,quoted:true};
   }
   return token(arg);
  })],git,packageFiles,earlierPackageWrite);
  if(outcome==='write'){
   if(nested||node.redirects?.length)return unsupported();
   wrote=true;
  }
  if(outcome==='check'){
   if(nested)return unsupported();
   checked=true;
  }
  if(name==='get-content')return dynamicText;
 }

 function pipeline(nodes:Syntax[],nested:boolean){
  if(!nodes.length)return unsupported();
  let previous:{value?:Value}|undefined;
  for(const node of nodes){
   if(node.kind!=='CommandAst'&&(previous||node.kind!=='CommandExpressionAst'))return unsupported();
   const value=node.kind==='CommandAst'?command(node,nested,previous):expression(childNodes(node)[0],nested);
   if(node.kind==='CommandExpressionAst'&&node.redirects?.length)return unsupported();
   previous={value};
  }
  return previous?.value;
 }
 function visit(node:Syntax,readOnly=false,conditional=false){
  const children=childNodes(node),[first,second]=children;
  switch(node.kind){
   case 'ScriptBlockAst':
    if(node.value)return unsupported();
    children.forEach(child=>visit(child,readOnly,conditional));return;
   case 'NamedBlockAst':
   case 'StatementBlockAst':
    children.forEach(child=>visit(child,readOnly,conditional));return;
   case 'AssignmentStatementAst':{
    const name=variable(first);
    // A test run may set ordinary environment variables to literal text first.
    if(name?.startsWith('env:')&&!conditional&&node.value==='Equals'){
     const key=name.slice(4),value=expression(second,true);
     if(!/^[a-z_][a-z0-9_]*$/.test(key)||protectedEnvironment.test(key)||typeof value!=='object'||value.temp)return unsupported();
     return;
    }
    if(conditional&&!readOnly||node.value!=='Equals'||!name||!localVariable.test(name)||
     ['lastexitcode','true','false','null','pwd','home','env','executioncontext','shellid'].includes(name))return unsupported();
    bindings.set(name,expression(second,true));return;
   }
   case 'IfStatementAst':
    children.forEach((child,index)=>{
     if(index%2===0&&index!==children.length-1)expression(child,true);
     else if(!readOnly)visit(child,false,true);
     else{
      const previous=new Map(bindings);
      visit(child,true,true);
      for(const key of bindings.keys())if(bindings.get(key)!==previous.get(key))bindings.set(key,undefined);
     }
    });
    return;
   case 'ExitStatementAst':
   case 'ThrowStatementAst':
    expression(first,true);return;
   case 'PipelineAst':
    pipeline(children,readOnly);return;
   default:return unsupported();
  }
 }
 try{
  const tree=parse(script);
  if(!tree)return;
  visit(tree);
  return wrote?'write':redirected||checked?'read':undefined;
 }catch(error){
  if(error instanceof EarlierPackageWriteError)throw error;
  return;
 }
}
