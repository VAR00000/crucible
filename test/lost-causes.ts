import {createRequire,stripTypeScriptTypes} from 'node:module';

interface Node {type:string;start:number;end:number;[key:string]:unknown}
const {parse}=createRequire(import.meta.url)('acorn') as {parse:(text:string,options:object)=>Node};

const children=(node:Node):Node[]=>Object.values(node).flat().filter((value):value is Node=>typeof (value as Node|null)?.type==='string');
const isFunction=(node:Node)=>node.type.includes('Function');
/** Fields of an answer that say that it failed, or what it said when all went well, but not why. */
const unhelpful=/^(?:ok|text|stdout)$/;
/** Fields in which a returned failure explains itself. */
const explains=/^(?:reason|message|finding|detail|error|summary|refused|problem|failure|note)$/;
/** What can fail for one reason only, which the message beside it names. */
const singleCause=/^(?:JSON\.parse|parseAzureJson|URL|TextDecoder|Error|String|Buffer\.concat|Array\.isArray)$|\.(?:toString|subarray|decode|includes)$/;

/** Whether `node` hands on one of `names`, and more of it than that it failed. */
const mentions=(node:Node,names:ReadonlySet<string>):boolean=>{
  if(node.type==='Identifier')return names.has(node.name as string);
  if(node.type==='MemberExpression'&&!node.computed){
    const object=node.object as Node;
    return object.type==='Identifier'?names.has(object.name as string)&&!unhelpful.test((node.property as Node).name as string):mentions(object,names);
  }
  return children(node).some(child=>mentions(child,names));
};
const identifiers=(node:Node|null):string[]=>!node?[]:node.type==='Identifier'?[node.name as string]:children(node).flatMap(identifiers);
/** Everything in `root` that runs there and then: no nested function, and no failure handler of its own. */
const within=(root:Node):Node[]=>{
  const all:Node[]=[],walk=(node:Node)=>{
    if(isFunction(node)||node!==root&&node.type==='CatchClause')return;
    all.push(node);children(node).forEach(walk);
  };
  walk(root);
  return all;
};

/**
 * The answers that a condition tests for failure: `X` of each `!X.ok`, `X.status!==0` or a bare `X.status`; `undefined` for one that nothing
 * keeps. With `passed`, those it tests for success (`X.ok`, `X.status===0`), so that the other branch handles the failure.
 */
function answers(test:Node,passed=false):(string|undefined)[]{
  const field=(node:Node|undefined,names:RegExp):Node|undefined=>node?.type==='ChainExpression'?field(node.expression as Node,names)
    :node?.type==='MemberExpression'&&names.test(String((node.property as Node).name))?node:undefined;
  const code=/^(?:status|exitCode)$/,compares=(operator:RegExp)=>test.type==='BinaryExpression'&&operator.test(test.operator as string)
    &&(test.right as Node).raw==='0'?field(test.left as Node,code):undefined;
  const read=passed?field(test,/^ok$/)??compares(/^===?$/)
    :test.type==='UnaryExpression'&&test.operator==='!'?field(test.argument as Node,/^ok$/):field(test,code)??compares(/^!==?$/);
  if(read){const object=read.object as Node;return [object.type==='Identifier'?object.name as string:undefined];}
  return test.type==='LogicalExpression'?children(test).flatMap(part=>answers(part,passed)):[];
}

/**
 * The places in a source text that report a failure in fixed words although the cause was at hand: a `catch` whose new error or returned
 * reason does not hand on what was caught, and a failed command or answer whose own words are dropped. A `catch` that first looks at the
 * error, or whose `try` can fail for one reason only, knows its cause; so does one that checks something else and reports that.
 * A comment `Cause left out: <why>` on the line or the one before keeps a place out.
 *
 * It does not see a failure that an early `return` on success leaves for the lines below, one that reaches its report through another
 * function or as `undefined`, or a `catch` that says nothing at all.
 */
export function lostCauses(source:string,typescript=true):{line:number;text:string}[]{
  const text=typescript?stripTypeScriptTypes(source,{mode:'strip'}):source,lines=source.split('\n'),found:{line:number;text:string}[]=[];
  const report=(node:Node)=>{
    const line=text.slice(0,node.start).split('\n').length;
    if(!lines.slice(Math.max(0,line-2),line).some(row=>/Cause left out: \S/.test(row)))
      found.push({line,text:text.slice(node.start,node.end).replace(/\s+/g,' ').slice(0,160)});
  };
  const isSentence=(node:Node)=>/^(?:Template)?Literal$/.test(node.type)&&/^.[A-Z]?[^\n]* [^\n]* /.test(text.slice(node.start,node.end))&&node.regex===undefined;
  /** Whether a value holds a fixed text where a failure explains itself. */
  const explained=(value:Node)=>within(value).some(part=>part.type==='Property'&&explains.test(String((part.key as Node).name))
    &&(typeof (part.value as Node).value==='string'||(part.value as Node).type==='TemplateLiteral'));
  const judge=(handler:Node,first:Iterable<string>,caught:boolean)=>{
    const names=new Set(first),nodes=within(handler);
    // A variable made from the cause counts as the cause. Twice, for one made from another.
    for(let turn=0;turn<2;turn++)for(const node of nodes){
      if(node.type==='VariableDeclarator'&&node.init&&mentions(node.init as Node,names))identifiers(node.id as Node).forEach(name=>names.add(name));
      const target=node.left as Node|undefined;
      if(node.type==='AssignmentExpression'&&target?.type==='Identifier'&&mentions(node.right as Node,names))names.add(target.name as string);
    }
    const tests=nodes.filter(node=>node!==handler&&/^(?:If|Conditional)/.test(node.type));
    const known=(node:Node)=>caught&&tests.some(test=>test.start<=node.start&&(test.end>=node.end
      ||mentions(test.test as Node,names)&&/\b(?:return|throw)\b/.test(text.slice(test.start,test.end))));
    // A log that got the cause keeps it, whatever the page beside it says, and so does a caller that gets the error itself.
    const told=nodes.some(node=>node.type==='ThrowStatement'&&mentions(node.argument as Node,names)||node.type==='CallExpression'&&(node.arguments as Node[]).some(part=>mentions(part,names)));
    for(const node of nodes){
      const value=(node.type==='ExpressionStatement'?node.expression:node.argument) as Node|null;
      if(!value||mentions(value,names)||known(node))continue;
      if(node.type==='ThrowStatement'?/^(?:New|Call)Expression$/.test(value.type)
        :node.type==='ReturnStatement'?explained(value)
          :caught&&!told&&node.type==='ExpressionStatement'&&value.type==='CallExpression'&&!/\.exec$/.test(text.slice((value.callee as Node).start,(value.callee as Node).end))&&(explained(value)||(value.arguments as Node[]).some(isSentence)))report(node);
    }
  };
  const visit=(node:Node)=>{
    const handler=node.handler as Node|null|undefined;
    if(node.type==='TryStatement'&&handler){
      const made=within(node.block as Node).filter(part=>/^(?:New|Call|Await|Import)Expression$/.test(part.type));
      if(!made.every(part=>part.type!=='AwaitExpression'&&part.callee&&singleCause.test(text.slice((part.callee as Node).start,(part.callee as Node).end))))
        judge(handler.body as Node,identifiers(handler.param as Node|null),true);
    }
    if(node.type==='IfStatement'||node.type==='ConditionalExpression')for(const passed of [false,true]){
      const failed=(passed?node.alternate:node.consequent) as Node|null,names=answers(node.test as Node,passed);
      if(!failed||!names.length)continue;
      const kept=new Set(names.filter(name=>name!==undefined));
      if(node.type==='IfStatement')judge(failed,kept,false);
      else if(explained(failed)&&!mentions(failed,kept))report(failed);
    }
    const callee=node.type==='CallExpression'?node.callee as Node:undefined,taken=(node.arguments as Node[]|undefined)?.[0];
    if(callee?.type==='MemberExpression'&&(callee.property as Node).name==='catch'&&taken&&isFunction(taken)){
      const body=taken.body as Node;
      judge(body,(taken.params as Node[]).flatMap(identifiers),true);
    }
    children(node).forEach(visit);
  };
  visit(parse(text,{ecmaVersion:'latest',sourceType:'module',allowHashBang:true}));
  return found;
}
