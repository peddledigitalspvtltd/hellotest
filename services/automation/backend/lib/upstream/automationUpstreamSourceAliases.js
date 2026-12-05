const {parse}=require('acorn');

const portableLocatorMethods=new Set(['locator','frameLocator','getByRole','getByLabel','getByText','getByPlaceholder','getByTitle','getByAltText','getByTestId','filter']);
const locatorMethods=new Set([...portableLocatorMethods,'first','last','nth']);
const actionMethods=new Set(['goto','goBack','click','dblclick','fill','type','press','pressSequentially','insertText','selectOption','check','uncheck','setChecked','hover','dragTo','accept','dismiss','switchTab','openTab','closeTab','close']);
const readMethods=new Set(['waitFor','waitForURL','waitForLoadState','textContent','innerText','inputValue','getAttribute','count','isVisible','isHidden','isEnabled','isDisabled','isChecked','title','url']);
const tabMethods=new Set(['switchTab','openTab','closeTab','close']);
const reserved=new Set(['page','playwrightPage','params','web','expect','undefined','String','Number','Boolean']);
const functions=new Set(['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression']);
const member=node=>node?.type==='MemberExpression'?(node.computed?node.property?.value:node.property?.name):null;
const root=node=>node?.type==='Identifier'?node.name:node?.type==='MemberExpression'?root(node.object):node?.type==='CallExpression'?root(node.callee):null;
const nativeCall=(node,known,unsafe)=>{
 const origin=root(node.callee);
 if(unsafe?.has(origin))return false;
 return origin==='expect'||(['page','playwrightPage','web'].includes(origin)||known?.has(origin))
  &&(locatorMethods.has(member(node.callee))||actionMethods.has(member(node.callee))||readMethods.has(member(node.callee)));
};
const walk=(node,visit,parent)=>{
 if(!node||typeof node!=='object')return;
 visit(node,parent);
 for(const value of Object.values(node))if(Array.isArray(value))value.forEach(child=>walk(child,visit,node));else if(value&&typeof value==='object')walk(value,visit,node);
};
function changesActiveTab(tree){
 let found=false;
 walk(tree,node=>{if(node.type==='CallExpression'&&tabMethods.has(member(node.callee)))found=true;});
 return found;
}
const names=(node,visit)=>{
 if(!node)return;
 if(node.type==='Identifier')visit(node.name);
 else if(node.type==='RestElement')names(node.argument,visit);
 else if(node.type==='AssignmentPattern')names(node.left,visit);
 else if(node.type==='ArrayPattern')node.elements.forEach(child=>names(child,visit));
 else if(node.type==='ObjectPattern')node.properties.forEach(property=>names(property.type==='RestElement'?property.argument:property.value,visit));
};
const writtenRoots=(node,visit)=>{
 if(!node)return;
 if(node.type==='Identifier'||node.type==='MemberExpression'){const name=root(node);if(name)visit(name);}
 else if(node.type==='RestElement')writtenRoots(node.argument,visit);
 else if(node.type==='AssignmentPattern')writtenRoots(node.left,visit);
 else if(node.type==='ArrayPattern')node.elements.forEach(child=>writtenRoots(child,visit));
 else if(node.type==='ObjectPattern')node.properties.forEach(property=>writtenRoots(property.type==='RestElement'?property.argument:property.value,visit));
};

/** Expand only immutable, earlier top-level scalar/page/locator aliases for
 * static proof. Source is never rewritten or executed. Objects, callbacks,
 * mutable/shadowed/escaped bindings and aliases across a tab change retain
 * their original AST and therefore cannot acquire native action authority. */
function parseNativeSourceAliases(source,{includeLocators=false}={}){
 const tree=parse(source,{ecmaVersion:'latest',allowAwaitOutsideFunction:true});
 const counts=new Map(),candidates=new Map(),unsafe=new Set();
 const bind=name=>counts.set(name,(counts.get(name)||0)+1);
 walk(tree,node=>{
  if(node.type==='VariableDeclarator')names(node.id,bind);
  if(functions.has(node.type)){if(node.id)bind(node.id.name);node.params.forEach(parameter=>names(parameter,bind));}
  if(node.type==='ClassDeclaration'&&node.id)bind(node.id.name);
  if(node.type==='CatchClause')names(node.param,bind);
  if(node.type==='AssignmentExpression'||node.type==='UpdateExpression'||node.type==='UnaryExpression'&&node.operator==='delete'){
   const target=node.type==='AssignmentExpression'?node.left:node.argument;
   writtenRoots(target,name=>unsafe.add(name));
  }
 });
 for(const statement of tree.body)if(statement.type==='VariableDeclaration'&&statement.kind==='const')for(const declaration of statement.declarations){
  if(declaration.id.type==='Identifier'&&!reserved.has(declaration.id.name)&&counts.get(declaration.id.name)===1)candidates.set(declaration.id.name,declaration.init);
 }
 for(const name of ['page','playwrightPage','params','expect','web'])if(counts.has(name))unsafe.add(name);
 const candidateNames=new Set(candidates.keys());
 // Passing a locator to an unknown helper can mutate the locator object. Do
 // not prove equivalence through an alias that escaped the native grammar.
 walk(tree,(node,parent)=>{
  if(node.type==='Identifier'&&node.name==='params'&&!(parent?.type==='MemberExpression'&&(parent.object===node||parent.property===node&&!parent.computed))
   &&!(parent?.type==='Property'&&parent.key===node&&!parent.computed&&!parent.shorthand))unsafe.add('params');
  if(node.type==='VariableDeclarator'&&!candidates.has(node.id?.name)||node.type==='AssignmentExpression'){
   walk(node.type==='VariableDeclarator'?node.init:node.right,child=>{if(child.type==='Identifier'&&candidates.has(child.name))unsafe.add(child.name);});
  }
  if(node.type==='ReturnStatement'&&node.argument?.type==='Identifier'&&candidates.has(node.argument.name))unsafe.add(node.argument.name);
  if(node.type==='ArrowFunctionExpression'&&node.body?.type==='Identifier'&&candidates.has(node.body.name))unsafe.add(node.body.name);
  if(node.type!=='CallExpression')return;
  const origin=root(node.callee);
  if(nativeCall(node,candidateNames,unsafe))return;
  node.arguments.forEach(argument=>walk(argument,(child,parent)=>{
   if(child.type==='Identifier'&&candidates.has(child.name)&&!(parent?.type==='MemberExpression'&&parent.property===child&&!parent.computed))unsafe.add(child.name);
  }));
  if(candidates.has(origin))unsafe.add(origin);
 });
 // If an escaped alias points to another alias, both refer to the same native
 // object. Neither may be expanded after that escape or a member assignment.
 let changed=true;
 while(changed){changed=false;for(const name of [...unsafe])walk(candidates.get(name),node=>{
  if(node.type==='Identifier'&&(candidates.has(node.name)||['page','playwrightPage','params'].includes(node.name))&&!unsafe.has(node.name)){unsafe.add(node.name);changed=true;}
 });}
 const aliases=new Map();let remaining=50000;
 const resolve=(node,budget={remaining:2000})=>{
  if(!node||--budget.remaining<0)return null;
  if(node.type==='Identifier'){
   if(['page','playwrightPage'].includes(node.name)&&!unsafe.has(node.name))return {node,kind:'page'};
   const alias=aliases.get(node.name);
   if(!alias||unsafe.has(node.name)||(budget.remaining-=alias.size)<0)return null;
   return alias;
  }
  if(node.type==='Literal'&&node.regex)return {node,kind:'options'};
  if(node.type==='Literal'&&[null,'string','number','boolean','bigint'].includes(node.value===null?null:typeof node.value))return {node,kind:'value'};
  if(node.type==='MemberExpression'&&!node.optional&&node.computed&&node.object?.name==='params'&&!unsafe.has('params')&&node.property?.type==='Literal'&&typeof node.property.value==='string')return {node,kind:'value'};
  const children=(items,allowLocator=false)=>{
   const resolved=items.map(item=>resolve(item,budget));
   return resolved.every(item=>item&&(item.kind==='value'||allowLocator&&['locator','page'].includes(item.kind)))?resolved.map(item=>item.node):null;
  };
  if(node.type==='TemplateLiteral'){
   const expressions=children(node.expressions);return expressions?{node:{...node,expressions},kind:'value'}:null;
  }
  if(node.type==='UnaryExpression'&&['!','+','-','~'].includes(node.operator)){
   const argument=resolve(node.argument,budget);return argument?.kind==='value'?{node:{...node,argument:argument.node},kind:'value'}:null;
  }
  if(node.type==='BinaryExpression'&&node.operator==='+'){
   const values=children([node.left,node.right]);return values?{node:{...node,left:values[0],right:values[1]},kind:'value'}:null;
  }
  // Inline locator options may contain another observed locator (filter.has),
  // but mutable object/array declarations are never registered as aliases.
  if(node.type==='ArrayExpression'){
   const elements=children(node.elements);return elements?{node:{...node,elements},kind:'options'}:null;
  }
  if(node.type==='ObjectExpression'){
   const properties=[];
   for(const property of node.properties){
    if(property.type!=='Property'||property.kind!=='init'||property.computed||property.method)return null;
    const value=resolve(property.value,budget);if(!value||!['value','locator','options'].includes(value.kind))return null;
    properties.push({...property,value:value.node,shorthand:false});
   }
   return {node:{...node,properties},kind:'options'};
  }
  if(node.type==='CallExpression'&&!node.optional&&node.callee.type==='MemberExpression'&&!node.callee.computed&&!node.callee.optional&&locatorMethods.has(member(node.callee))){
   const owner=resolve(node.callee.object,budget),args=node.arguments.map(argument=>resolve(argument,budget));
   if(!owner||!['page','locator'].includes(owner.kind)||args.some(argument=>!argument||!['value','locator','options'].includes(argument.kind)))return null;
   return {node:{...node,callee:{...node.callee,object:owner.node},arguments:args.map(argument=>argument.node)},kind:'locator'};
  }
  return null;
 };
 const expand=(node,parent,key)=>{
  if(!node||typeof node!=='object'||functions.has(node.type))return node;
  if(node.type==='Identifier'&&aliases.has(node.name)&&!unsafe.has(node.name)){
   const binding=parent?.type==='VariableDeclarator'&&key==='id';
   const property=parent?.type==='MemberExpression'&&key==='property'&&!parent.computed||parent?.type==='Property'&&key==='key'&&!parent.computed;
   const alias=aliases.get(node.name);
   if(!binding&&!property&&remaining>=alias.size){remaining-=alias.size;return alias.node;}
  }
  const result={...node};
  for(const [field,value]of Object.entries(node))if(Array.isArray(value))result[field]=value.map(child=>expand(child,node,field));else if(value&&typeof value==='object')result[field]=expand(value,node,field);
  if(result.type==='Property'&&result.shorthand&&result.value!==node.value)result.shorthand=false;
  return result;
 };
 const opaque=node=>{
  const known=new Set([...aliases].filter(([,alias])=>['page','locator'].includes(alias.kind)).map(([name])=>name));let found=false;
  walk(node,child=>{if(child.type==='CallExpression'&&!nativeCall(child,known,unsafe))found=true;});return found;
 };
 const body=[];
 for(const statement of tree.body){
  // An opaque helper can change params or the active page. Only statements in
  // the native grammar can preserve an earlier alias's runtime meaning.
  if(statement.type==='VariableDeclaration'){
   const declarations=[];
   for(const declaration of statement.declarations){
    if(opaque(declaration.init))aliases.clear();
    const init=expand(declaration.init),resolved=resolve(declaration.init);
    declarations.push({...declaration,init});
    if(candidates.has(declaration.id.name)&&!unsafe.has(declaration.id.name)&&resolved&&['value','page','locator'].includes(resolved.kind)){
     let size=0;walk(resolved.node,()=>size++);if(size<=2000)aliases.set(declaration.id.name,{...resolved,size});
    }
   }
   body.push({...statement,declarations});
  }else{
   if(opaque(statement))aliases.clear();
   body.push(statement.type==='ExpressionStatement'?expand(statement):statement);
  }
  if(changesActiveTab(statement))for(const [name,alias]of aliases)if(alias.kind!=='value')aliases.delete(name);
 }
 return {...tree,body,...(includeLocators?{activeLocators:new Map([...aliases].filter(([,item])=>item.kind==='locator').map(([name,item])=>[name,item.node]))}:{})};
}

/** A child filtered by a selector rooted in its own containing element
 * searches for that container again inside the child. Require a relative
 * inner locator and leave the original scope on the outer locator. */
function assertRelativeLocatorFilters(source) {
 const tree=parseNativeSourceAliases(source);
 const method=node=>node?.type==='CallExpression'?member(node.callee):null;
 const relativeTextMethods=new Set(['getByRole','getByText','getByLabel','getByTestId','getByPlaceholder','getByTitle','getByAltText']);
 walk(tree,node=>{
  const name=method(node);
  if(name!=='locator'&&name!=='filter')return;
  const outer=name==='locator'?node:node.callee.object;
  if(method(outer)!=='locator')return;
  const selector=outer.arguments[0]?.value;
  const container=outer.callee.object;
  if(typeof selector!=='string'||!/^\s*[*.#\[A-Za-z][^,:]*$/.test(selector)||/\s|[>+~]/.test(selector.trim())
   ||container.type!=='CallExpression'||method(container)==='frameLocator')return;
  const options=node.arguments[name==='locator'?1:0];
  if(options?.type!=='ObjectExpression')return;
  for(const option of options.properties){
   if(option.type!=='Property'||option.computed||!['has','hasNot'].includes(option.key.name??option.key.value))continue;
   const inner=option.value;
   if(!relativeTextMethods.has(method(inner)))continue;
   const scope=inner.callee.object;
   if(scope.type!=='CallExpression'||scope.start!==container.start||scope.end!==container.end)continue;
   throw Object.assign(new Error('The filter descendant starts from the same containing element as the outer row. Keep the outer container scope and start the inner has or hasNot locator from page or the same frame, so it resolves inside each candidate row.'),{
    code:'AUTOMATION_UPSTREAM_RELATIVE_LOCATOR_REQUIRED',statusCode:422
   });
  }
 });
}

const sectionBindings=new Set([...reserved,'capture','driver','bindings','Array','Object','RegExp','Date','Promise','Math','JSON','console','NaN','Infinity']);
const iterationScopes=new Set(['BlockStatement','ForStatement','ForOfStatement','ForInStatement','SwitchStatement','CatchClause']);

function inspectSectionRoots(tree){
 const scopes=new WeakMap(),calls=[];
 const declared=new Set(),assigned=new Set();
 const base={names:new Set(sectionBindings),parent:null};
 base.varScope=base;
 const declare=(scope,name)=>{scope.names.add(name);declared.add(name);};
 const index=(node,parent)=>{
  if(!node||typeof node!=='object')return;
  const fn=functions.has(node.type);
  const scope=fn||iterationScopes.has(node.type)?{names:new Set(),parent,varScope:parent.varScope}:parent;
  if(fn){
   scope.varScope=scope;
   if(node.id)declare(scope,node.id.name);
   node.params.forEach(param=>names(param,name=>declare(scope,name)));
  }
  if((node.type==='FunctionDeclaration'||node.type==='ClassDeclaration')&&node.id)declare(parent,node.id.name);
  if(node.type==='CatchClause')names(node.param,name=>declare(scope,name));
  if(node.type==='VariableDeclaration'){
   const owner=node.kind==='var'?scope.varScope:scope;
   node.declarations.forEach(item=>names(item.id,name=>declare(owner,name)));
  }
  if(node.type==='AssignmentExpression'||node.type==='UpdateExpression'||node.type==='UnaryExpression'&&node.operator==='delete'){
   const target=node.type==='AssignmentExpression'?node.left:node.argument;
   writtenRoots(target,name=>assigned.add(name));
  }
  if(node.type==='CallExpression'){scopes.set(node,scope);calls.push(node);}
  for(const value of Object.values(node))if(Array.isArray(value))value.forEach(child=>index(child,scope));else if(value&&typeof value==='object')index(value,scope);
 };
 index(tree,base);
 const found=new Set();
 const bound=(scope,name)=>scope&&(scope.names.has(name)||bound(scope.parent,name));
 for(const call of calls){
  const method=member(call.callee);
  const matcher=call.callee?.name==='expect'||call.callee?.object?.name==='expect'&&method==='soft';
  const target=matcher?call.arguments[0]:locatorMethods.has(method)||actionMethods.has(method)||readMethods.has(method)?call.callee.object:null;
  const name=root(target);
  if(name&&!bound(scopes.get(call),name))found.add(name);
 }
 const pageRootChanged=['page','playwrightPage'].some(name=>declared.has(name)||assigned.has(name));
 return {unresolved:found,assigned,pageRootChanged};
}

function renderPortableLocator(node,source){
 if(node?.type==='Identifier'&&['page','playwrightPage'].includes(node.name))return node.name;
 if(node?.type==='Literal'){
  if(typeof node.value==='string'&&/\baria-ref=/.test(node.value))return null;
  return node.regex?source.slice(node.start,node.end):typeof node.value==='bigint'?null:JSON.stringify(node.value);
 }
 if(node?.type==='ObjectExpression'){
  const entries=[];
  for(const property of node.properties){
   if(property.type!=='Property'||property.kind!=='init'||property.computed||property.method||property.shorthand)return null;
   const key=property.key.name??property.key.value,value=renderPortableLocator(property.value,source);
   if(typeof key!=='string'||key==='__proto__'||value==null)return null;
   const keySource=property.key.type==='Identifier'?key:JSON.stringify(key);
   entries.push(`${keySource}: ${value}`);
  }
  return `{ ${entries.join(', ')} }`;
 }
 if(node?.type!=='CallExpression'||node.optional||node.callee.type!=='MemberExpression'||node.callee.optional||node.callee.computed)return null;
 const method=member(node.callee);
 if(!portableLocatorMethods.has(method))return null;
 const receiver=renderPortableLocator(node.callee.object,source),args=node.arguments.map(value=>renderPortableLocator(value,source));
 return receiver&&args.every(value=>value!=null)?`${receiver}.${method}(${args.join(', ')})`:null;
}

/** Each saved step gets a fresh JavaScript body. Earlier validated locator
 * aliases may be declared again as lazy queries; earlier actions and reads
 * never become part of the current section. */
function restoreSectionLocatorAliases(source,previousSources=[]){
 const tree=parse(source,{ecmaVersion:'latest',allowAwaitOutsideFunction:true});
 const {unresolved,assigned,pageRootChanged}=inspectSectionRoots(tree);
 if(!unresolved.size)return source;
 const declarations=[],shadowed=new Set();
 const portableSources=pageRootChanged||changesActiveTab(tree)?[]:previousSources;
 for(const prior of [...portableSources].reverse()){
  let priorTree;
  try{priorTree=parseNativeSourceAliases(prior,{includeLocators:true});}catch{continue;}
  for(const [name,locator] of priorTree.activeLocators){
   if(assigned.has(name)||shadowed.has(name)||!unresolved.has(name))continue;
   const rendered=renderPortableLocator(locator,prior);
   if(!rendered)continue;
   declarations.push(`const ${name} = ${rendered};`);
   unresolved.delete(name);
  }
  if(!unresolved.size||changesActiveTab(priorTree))break;
  for(const statement of priorTree.body){
   if(statement.type==='VariableDeclaration')statement.declarations.forEach(item=>names(item.id,name=>shadowed.add(name)));
   if(statement.type==='ClassDeclaration'||statement.type==='FunctionDeclaration')names(statement.id,name=>shadowed.add(name));
  }
 }
 if(unresolved.size){
  const bindings=[...unresolved].slice(0,8).map(name=>name.slice(0,100));
  throw Object.assign(new Error(`Declare the locator or assertion bindings ${bindings.join(', ')} in this section using its current observed page and authorized data. Earlier section variables are unavailable during replay. Preserve its confirmed native actions.`),{
   code:'AUTOMATION_UPSTREAM_SECTION_BINDING_REQUIRED',statusCode:422,nonRetryable:true,
   validation_errors:bindings.map(name=>({path:'/automation_code',keyword:'section_binding',message:`Declare ${name} in this section.`}))
  });
 }
 const at=tree.body.find(statement=>!statement.directive)?.start??source.length;
 return `${source.slice(0,at)}${declarations.join('\n')}\n${source.slice(at)}`;
}

module.exports={parseNativeSourceAliases,restoreSectionLocatorAliases,assertRelativeLocatorFilters,nativeActionMethods:actionMethods};
