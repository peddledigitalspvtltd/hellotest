export { buildAutomationRepositoryFields, preparePlaywrightRepository } from "./automationRepository.mjs";
import { prepareAutomationExportSource, automationExportRuntimeUsage, leadingLiteralPageNavigation } from "./automationExportSource.mjs";
import { parseApiRequestSource } from "./apiRequestSource.mjs";
import { buildApiValidationAssertionCode, apiAssertionParameterExpression } from "./apiValidation.mjs";
import { hasConfiguredCaseExecutionHooks } from "./automationCaseExecutionHooks.mjs";
import { usesExpressionParameterBindings } from "./automationParameterMode.mjs";
import { portableFrameRuntime } from "./playwrightArtifactFrameRuntime.mjs";
import { portableApiPathParameters } from "./apiPathParameters.mjs";
export const PLAYWRIGHT_ARTIFACT_RUNTIME_VERSION = "1.65.0-alpha-2026-10-30";
// The export is deliberately independent of the application's injected runtime.
const runtime = String.raw `
// RuntimeValue is the compatibility boundary for saved JavaScript instructions and API JSON.
// Playwright fixtures, test data, locators and assertions retain their native types.
type RuntimeValue = any;
type DataValues = Record<string, string>;
${portableFrameRuntime}
function runtimeFor(initialPage: Page | undefined, request: APIRequestContext, initialContext: BrowserContext | undefined, params: DataValues, repository: Record<string,string>, baseURL: string, captured: DataValues, onPageChange: (next: Page) => void) {
  // The runtime requests browser fixtures only for runnable web sections.
  let page = initialPage!;
  const context = initialContext!;
  let parameterExpressions = false, directRecordedLocators = false;
  const setParameterBindingsMode = (nativeExpressions: boolean, recordedLocators = false) => {
    parameterExpressions = nativeExpressions;
    directRecordedLocators = recordedLocators;
  };
  const keyOf = (key: unknown): string => String(key).replace(/^@/, '').replace(/^([tsr])\.\[((?:\\.|[^\]\\])+)\]$/i, (_,scope,name) => scope + '.' + name.replace(/\\([\\\]])/g,'$1')).toLowerCase();
  const capture = (key: unknown, value: RuntimeValue) => { params[keyOf(key)] = captured[keyOf(key)] = String(value ?? ''); return value; };
  const text = (value: unknown): string => parameterExpressions ? String(value ?? '') : String(value ?? '').replace(/(?<![A-Za-z0-9_])@(?:(t|s|r)\.)?(\[(?:\\.|[^\]\\\r\n])+\]|[A-Za-z][A-Za-z0-9_-]*)/gi, (token, scope, rawName, offset, source) => {
    if(!scope&&/^[tsr]$/i.test(rawName)&&source[offset+token.length]==='.')return token;
    let name = keyOf((scope || 'r') + '.' + rawName);
    if(!scope&&!(name in params)&&('t.'+name.slice(2)) in params)name='t.'+name.slice(2);
    if (!(name in params)) throw new Error('Missing parameter @' + name + '. Supply it with QAIRA_DATA_JSON.');
    return String(params[name]);
  });
  const resolve = (value: RuntimeValue): RuntimeValue => typeof value === 'string' ? text(value) : Array.isArray(value) ? value.map(resolve) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k,v]) => [k,resolve(v)])) : value;
  const repositoryIndex = new Map(Object.entries(repository).map(([reference,expression]) => [reference.toLowerCase(),expression]));
  type PopupScope = {route: string; routeHash?: string};
  const popupScopes = new Map(Object.entries(repositoryPageScopes));
  const selectedOwnedPopups = new WeakSet<Page>();
  const guardedRepositoryLocators = new WeakMap<object,PopupScope[]>();
  const popupScopeFor = (target: unknown) => directRecordedLocators ? undefined : popupScopes.get(text(target).toLowerCase());
  const assertPopupScope = (owner: Page, scope?: PopupScope) => {
    if (!scope) return;
    if (owner !== page || owner.isClosed() || !selectedOwnedPopups.has(owner)) throw new Error('Select the captured owned popup before using this repository field.');
    const url = new URL(owner.url());
    if (url.username || url.password || url.origin + url.pathname !== scope.route || scope.routeHash && hashRepositoryRoute(url.href) !== scope.routeHash) {
      throw new Error('The selected popup does not match the verified repository route.');
    }
  };
  const markPopupScope = <T extends object>(value: T, ...scopes: Array<PopupScope | undefined>): T => {
    const combined = [...new Set([...(guardedRepositoryLocators.get(value) || []),...scopes.filter(scope => scope !== undefined)])];
    if (combined.length) guardedRepositoryLocators.set(value,combined);
    return value;
  };
  const repositoryScreens = new Set([...repositoryIndex.keys(),...Object.keys(repositoryIssues)].map(reference => reference.slice(0,reference.indexOf('.'))).filter(Boolean));
  const repositoryTarget = (target: unknown): string => {
    const value=text(target),key=value.toLowerCase();
    if(directRecordedLocators)return value;
    if(repositoryIssues[key])throw new Error(repositoryIssues[key]);
    if(repositoryIndex.has(key))return text(repositoryIndex.get(key));
    if(/^[\w -]+\.[\w .-]+$/.test(value) && repositoryScreens.has(key.slice(0,key.indexOf('.'))))throw new Error('Missing repository reference '+value+'. Export its saved locator before running this test.');
    return value;
  };
  const capturedScopePattern = /^(?:#(?:[\w-]|\\(?:[0-9a-f]{1,6} ?|[^\r\n]))+|(?:[a-z][\w-]*)?\[(?:data-testid|data-test|data-qa|data-cy|data-test-id|data-pw|name|aria-label|aria-labelledby)="(?:[^"\\\u0000-\u001f\u007f]|\\[^\r\n])+"\])$/i;
  const quotedLiteral = /(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')/.source;
  const scopedExpression = new RegExp('^(?:page\\.)?locator\\s*\\(\\s*(' + quotedLiteral + ')\\s*,?\\s*\\)\\s*\\.\\s*(getByRole|getByLabel)\\s*\\(\\s*(' + quotedLiteral + ')\\s*,\\s*\\{((?:' + quotedLiteral + '|[^{}"\x27])*)\\}\\s*,?\\s*\\)\\s*;?$');
  const exactOption = /(?:exact|"exact"|'exact')\s*:\s*true/.source;
  const nameOption = /(?:name|"name"|'name')\s*:\s*/.source + '(' + quotedLiteral + ')';
  const scopedLabelOptions = new RegExp('^\\s*' + exactOption + '\\s*,?\\s*$');
  const scopedRoleOptions = new RegExp('^\\s*(?:' + nameOption + '\\s*,\\s*' + exactOption + '|' + exactOption + '\\s*,\\s*' + nameOption + ')\\s*,?\\s*$');
  const readCapturedString = (literal: string): string => {
    const json = literal.startsWith('"') ? literal : '"' + literal.slice(1,-1).replace(/\\.|"/g, token => token === "\\'" ? "'" : token === '"' ? '\\"' : token) + '"';
    return JSON.parse(json);
  };
  const framePrefix = new RegExp('^frameLocator\\s*\\(\\s*(' + quotedLiteral + ')\\s*\\)\\s*\\.\\s*');
  const repositoryLocator = (scope: RuntimeValue, expression: string): Locator => {
    expression = expression.trim();
    if (/^(?:page\.)?(?:locator|frameLocator|getBy\w+)\s*\(/.test(expression) && expression.endsWith(';')) expression = expression.slice(0,-1).trimEnd();
    if (/^(?:page\.)?frameLocator\s*\(/.test(expression)) {
      if (expression.length > 4000 || typeof scope.goto !== 'function') throw new Error('A repository frame path requires the current page.');
      expression = expression.replace(/^page\./,'');
      const owner: Page = originals.get(scope) || scope;
      const path: string[] = [];
      let frame: RuntimeValue = owner;
      while (expression.startsWith('frameLocator')) {
        const match = framePrefix.exec(expression);
        if (!match || path.length === 3) throw new Error('Invalid recorded repository frame path.');
        const selector = readCapturedString(match[1]);
        path.push(selector);
        frame = frame.frameLocator(selector);
        expression = expression.slice(match[0].length);
      }
      if (!/^(?:locator|getByRole|getByText|getByLabel|getByPlaceholder|getByTestId|getByTitle|getByAltText)\s*\(/.test(expression)) throw new Error('A repository frame path requires a supported terminal locator.');
      return wrapPage(repositoryLocator(frame,expression),owner,path);
    }
    const scoped = expression.length <= 1_000 ? expression.match(scopedExpression) : null;
    if (scoped) {
      const [,anchorLiteral,method,identityLiteral,options] = scoped;
      const anchor = readCapturedString(anchorLiteral), identity = readCapturedString(identityLiteral);
      if (!capturedScopePattern.test(anchor) || anchor.length > 500 || /^#(?:body|html)$/i.test(anchor)
        || !identity.trim() || identity.length > 160) throw new Error('Invalid captured repository locator scope or identity.');
      const owner = scope.locator(anchor);
      if (method === 'getByLabel' && scopedLabelOptions.test(options)) return owner.getByLabel(identity,{exact:true});
      const names = options.match(scopedRoleOptions);
      const name = names && readCapturedString(names[1] || names[2]);
      if (method === 'getByRole' && /^[a-z][a-z0-9-]{0,63}$/.test(identity) && name?.trim() && name.length <= 160) return owner.getByRole(identity,{name,exact:true});
      throw new Error('Captured repository locators require an exact role and name or an exact label.');
    }
    const suffix=expression.match(/\.(nth\(\s*(\d+)\s*\)|first\(\s*\)|last\(\s*\))$/);
    const value=suffix ? expression.slice(0,suffix.index) : expression;
    const argument = (name='') => {
      const pattern=name ? new RegExp('\\b'+name+'["\x27]?\\s*:\\s*(["\x27\x60])((?:\\\\.|(?!\\1)[\\s\\S])*?)\\1','i') : /\(\s*(["'\x60])((?:\\.|(?!\1)[\s\S])*?)\1/;
      const first=value.match(/\(\s*(["'\x60])((?:\\.|(?!\1)[\s\S])*?)\1/);
      const input=name && first ? value.slice(first.index!+first[0].length) : value;
      const match=input.match(pattern);if (!match) throw new Error('Repository locator requires a literal '+(name || 'first argument')+'. Export the original locator as Playwright source when using expressions or regular expressions.');
      if(match[1] === String.fromCharCode(96) && match[2].includes('$'+'{'))throw new Error('Dynamic repository locator expressions must be authored in the section source.');
      if (match[1] === '"') {try {return JSON.parse('"'+match[2]+'"');} catch {}}
      return match[2].replace(/\\(["'\x60\\])/g,'$1');
    };
    const method=value.match(/^(?:page\.)?(getByRole|getByLabel|getByPlaceholder|getByText|getByTestId|getByTitle|getByAltText|locator)\s*\(/i)?.[1];
    let exact=true,hasName=false;
    if(!method && /^(?:page\.)?getBy\w+\s*\(/i.test(value))throw new Error('Unsupported repository locator method: '+value);
    if (method) {
      let depth=0,quote='',escaped=false,closed=false;
      for(let index=value.indexOf('(');index<value.length;index++) {
        const char=value[index];
        if(quote){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char===quote)quote='';}
        else if(['"',"'",String.fromCharCode(96)].includes(char))quote=char;
        else if(char==='(')depth++;
        else if(char===')'&&--depth===0){if(value.slice(index+1).trim())throw new Error('Unsupported repository locator chain');closed=true;break;}
      }
      if(!closed)throw new Error('Invalid repository locator');
      argument();
      // Never ignore selector options: doing so can select a different element.
      // Strip literal contents before checking the small supported option grammar.
      const structure=value.replace(/(["'\x60])(?:\\.|(?!\1)[\s\S])*?\1/g,(literal,quote,offset) => /^\s*:/.test(value.slice(offset+literal.length)) ? literal.slice(1,-1) : '""');
      hasName=/\bname\s*:/.test(structure);
      if(hasName)argument('name');
      exact=!/\bexact\s*:\s*false\b/.test(structure);
      const argumentsText=structure.slice(structure.indexOf('(')+1,-1).trim();
      const allowedOptions=method.toLowerCase() === 'getbyrole' ? /^(?:name\s*:\s*""|exact\s*:\s*(?:true|false))(?:\s*,\s*(?:name\s*:\s*""|exact\s*:\s*(?:true|false)))*\s*,?\s*$/ : /^exact\s*:\s*(?:true|false)\s*,?\s*$/;
      const options=argumentsText.match(/^""\s*,\s*\{([\s\S]*)\}\s*$/);
      const keys=[...structure.matchAll(/\b(name|exact)\s*:/g)].map(match=>match[1]);
      if(argumentsText !== '""' && (!options || ['locator','getbytestid'].includes(method.toLowerCase()) || (options[1].trim() && !allowedOptions.test(options[1].trim())) || new Set(keys).size !== keys.length))throw new Error('Unsupported repository locator options. Preserve them in authored Playwright section source instead of dropping selector constraints.');
    }
    const role=value.match(/^role=([^\[]+)(?:\[name=["']?(.+?)["']?\])?$/i);
    const shorthand=value.match(/^(text|label|placeholder|title|alt|alttext|testid|data-testid)=(.+)$/i);
    let found;
    if (method?.toLowerCase()==='getbyrole') {const name=hasName ? argument('name') : undefined;found=scope.getByRole(argument(),name !== undefined ? {name,exact} : undefined);}
    else if (method?.toLowerCase()==='locator') found=scope.locator(argument());
    else if (method) found=scope[({getbylabel:'getByLabel',getbyplaceholder:'getByPlaceholder',getbytext:'getByText',getbytestid:'getByTestId',getbytitle:'getByTitle',getbyalttext:'getByAltText'} as Record<string,string>)[method.toLowerCase()]](argument(),{exact});
    else if (role) found=scope.getByRole(role[1].trim(),role[2] ? {name:role[2],exact} : undefined);
    else if (shorthand) found=scope[({text:'getByText',label:'getByLabel',placeholder:'getByPlaceholder',title:'getByTitle',alt:'getByAltText',alttext:'getByAltText',testid:'getByTestId','data-testid':'getByTestId'} as Record<string,string>)[shorthand[1].toLowerCase()]](shorthand[2].replace(/^["']|["']$/g,''),{exact});
    else found=scope.locator(value);
    return suffix ? suffix[1].startsWith('nth') ? found.nth(Number(suffix[2])) : suffix[1].startsWith('last') ? found.last() : found.first() : found;
  };
  const locator = (target: unknown): Locator => {
    const scope = popupScopeFor(target);
    assertPopupScope(page,scope);
    const found = repositoryLocator(page,repositoryTarget(target));
    return scope ? markPopupScope(wrapPage(found,page),scope) : found;
  };
  const url = (value: unknown): string => baseURL ? new URL(text(value), baseURL).href : text(value);
  const readinessByPage = new WeakMap<Page, ReturnType<typeof attachReadiness>>();
  const framePolicy = createPortableFramePolicy();
  function attachReadiness(current: Page) {
    const requests = new Map<PlaywrightRequest, number>();
    const observers = new Set<() => void>();
    let documentVersion = 0, observedDocument = -1, trafficVersion = 0, observedTraffic = 0;
    const hasActiveTraffic = (since: number) => [...requests.values()].some(version => version > since);
    const notify = () => { for (const observer of observers) observer(); };
    current.on('framenavigated', frame => { if (frame === current.mainFrame()) documentVersion++; });
    current.on('request', request => {
      if (!['document','fetch','xhr'].includes(request.resourceType())) return;
      requests.set(request,++trafficVersion);
      notify();
    });
    const finished = (request: PlaywrightRequest) => { if (requests.delete(request)) notify(); };
    current.on('requestfinished', finished);
    current.on('requestfailed', finished);
    let disposed = false;
    const dispose = () => { disposed = true; requests.clear(); notify(); };
    current.on('close', dispose);
    current.on('crash', dispose);
    const waitForDOM = async (timeout: number) => {
      if (timeout <= 0 || disposed || current.isClosed()) return false;
      return current.waitForLoadState('domcontentloaded',{timeout}).then(() => true,() => false);
    };
    // Fresh application requests are advisory. A page-wide networkidle wait
    // is used only when the saved instructions explicitly request it.
    const settleRequests = async (timeout: number) => {
      if (timeout <= 0 || disposed || !hasActiveTraffic(observedTraffic)) return;
      const since = observedTraffic;
      await new Promise<void>(resolve => {
        let quiet: ReturnType<typeof setTimeout> | undefined;
        const finish = () => { clearTimeout(timer); clearTimeout(quiet); observers.delete(check); resolve(); };
        const check = () => {
          clearTimeout(quiet);
          if (disposed) finish();
          else if (!hasActiveTraffic(since)) quiet = setTimeout(finish,50);
        };
        const timer = setTimeout(finish,timeout);
        observers.add(check);
        check();
      });
      observedTraffic = trafficVersion;
    };
    const afterNavigation = async () => {
      const version = documentVersion;
      if (await waitForDOM(executionOptions.domcontentloadedWait)) observedDocument = version;
      await settleRequests(executionOptions.networkIdleWait);
    };
    let pending: Promise<void> | undefined;
    const beforeAction = (timeout: number) => {
      if (pending) return pending;
      const budget = Math.min(500,Math.floor(timeout / 4));
      if (budget <= 0 || disposed || current.isClosed()) return;
      if (executionOptions.domcontentloadedWait <= 0 && (executionOptions.networkIdleWait <= 0 || !hasActiveTraffic(observedTraffic))) return;
      pending = (async () => {
        const deadline = Date.now() + budget;
        if (executionOptions.domcontentloadedWait > 0 && documentVersion !== observedDocument) {
          const version = documentVersion;
          if (await waitForDOM(Math.min(budget,executionOptions.domcontentloadedWait))) observedDocument=version;
        }
        const remaining=deadline-Date.now();
        if (remaining <= 0 || disposed || current.isClosed()) return;
        const domBudget=Math.min(remaining,executionOptions.domcontentloadedWait);
        const networkBudget=Math.min(remaining,executionOptions.networkIdleWait);
        const waits: Promise<void>[]=[];
        if (domBudget>0) waits.push(current.locator(':root[aria-busy="true"], body[aria-busy="true"], main[aria-busy="true"], [role="main"][aria-busy="true"]').first()
          .waitFor({state:'detached',timeout:domBudget}).catch(()=>undefined));
        waits.push(settleRequests(networkBudget));
        await Promise.all(waits);
      })().finally(() => { pending=undefined; });
      return pending;
    };
    return {afterNavigation,beforeAction};
  }
  const readiness = (current: Page) => {
    const found = readinessByPage.get(current);
    if (found) return found;
    const created = attachReadiness(current);
    readinessByPage.set(current,created);
    return created;
  };
  if (initialPage) readiness(initialPage);
  initialContext?.on('page',candidate => readiness(candidate));
  const start = async () => {
    if (!baseURL || !startsBrowser) return;
    if (leadingNavigation !== null) {
      try { if (new URL(leadingNavigation,baseURL).href === new URL(baseURL).href) return; }
      catch { /* An invalid recorded target still fails where it was authored. */ }
    }
    await page.goto(baseURL,{waitUntil:'commit'});
    framePolicy.rememberOrigin(page);
    await readiness(page).afterNavigation();
  };
  const conditionOptions = (options: RuntimeValue) => options?.timeout === undefined ? {...options,timeout:executionOptions.assertionTimeout} : options;
  const actionOptions = (options: RuntimeValue) => options?.timeout === undefined && options?.timeoutMs !== undefined ? {...options,timeout:options.timeoutMs} : options;
  const runAction = async <T>(owner: Page, options: RuntimeValue, invoke: () => T): Promise<Awaited<T>> => {
    const timeout = options?.timeout;
    await readiness(owner).beforeAction(typeof timeout === 'number' && timeout > 0 ? timeout : executionOptions.actionTimeout);
    return await invoke();
  };
  // Match the runner's native Playwright bindings: source authored with page.*
  // resolves data and repository references just like web.* instructions.
  const originals = new WeakMap<object,RuntimeValue>();
  const proxies = new WeakMap<object,RuntimeValue>();
  const recordedScopes = new WeakMap<object,{page: Page; framePath: string[]}>();
  const scopedCalls = new Set(['count','isVisible','isHidden','isEnabled','isDisabled','isEditable','isChecked','innerText','textContent','inputValue','getAttribute',
    'allTextContents','allInnerTexts','waitFor','boundingBox','screenshot','evaluate','evaluateHandle','elementHandle']);
  const interpolateMethods = new Set(['getByRole','getByText','getByLabel','getByPlaceholder','getByTestId','getByTitle','getByAltText','fill','type','press','pressSequentially','insertText','selectOption','filter','waitForURL']);
  const selectorMethods = new Set(['click','dblclick','fill','type','press','check','uncheck','setChecked','selectOption','setInputFiles','hover','focus','tap','textContent','innerText','inputValue','getAttribute','waitForSelector']);
  const pageConditionWaits = new Set(['waitForSelector','waitForLoadState','waitForRequest','waitForResponse']);
  const actions = new Set(['click','dblclick','tap','fill','type','press','pressSequentially','selectOption','check','uncheck','setChecked','hover','focus','blur','clear','setInputFiles','dragTo','dragAndDrop','dispatchEvent','scrollIntoViewIfNeeded','selectText']);
  const selectorActionsWithValue = new Set(['fill','type','press','setChecked','selectOption','setInputFiles','dragAndDrop']);
  const semanticSelector = /^(?:page\.)?(?:getBy\w+|locator|frameLocator)\s*\(|^(?:role|text|label|placeholder|title|alt|alttext|testid|data-testid)=/;
  const directInputActions = new Set(['press','type','insertText','down','up','click','dblclick','move','wheel','tap']);
  const navigationMethods = new Set(['goto','reload','goBack','goForward']);
  const transform = (value: RuntimeValue, interpolate = false): RuntimeValue => {
    if (typeof value === 'string') return interpolate ? text(value) : value;
    if (!value || typeof value !== 'object') return value;
    if (originals.has(value)) return originals.get(value);
    if (Array.isArray(value)) return value.map(entry => transform(entry,interpolate));
    if (Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([key,entry]) => [key,transform(entry,interpolate)]));
    return value;
  };
  const inputDevices = new WeakSet<object>();
  const wrapPage = (target: RuntimeValue, owner: Page = page, framePath: string[] | null = [], ownerSelector?: string): RuntimeValue => {
    if (!target || typeof target !== 'object') return target;
    if (originals.has(target)) return target;
    const isPage = typeof target.goto === 'function' && typeof target.locator === 'function';
    const isLocator = typeof target.count === 'function' && typeof target.click === 'function';
    const isFrameLocator = typeof target.frameLocator === 'function' && typeof target.getByRole === 'function';
    if (!isPage && !isLocator && !isFrameLocator && !inputDevices.has(target)) return target;
    if (isPage && typeof target.context === 'function') { owner=target;framePath=[]; }
    if (proxies.has(target)) return proxies.get(target);
    const proxy = new Proxy(target,{get(native,key) {
      const method=Reflect.get(native,key,native);
      if (isPage && ['keyboard','mouse','touchscreen'].includes(String(key)) && method && typeof method === 'object') {
        inputDevices.add(method);
        return wrapPage(method,owner);
      }
      if (typeof method !== 'function' || key === 'constructor') return method;
      return (...input: RuntimeValue[]) => {
        const name=String(key),args=input.map(value => transform(value,interpolateMethods.has(name)));
        const scopes = [...new Set([...(guardedRepositoryLocators.get(proxy) || []),...input.flatMap(value => value && typeof value === 'object'
          ? [value,value.has,value.hasNot].flatMap(candidate => guardedRepositoryLocators.get(candidate) || []) : [])])];
        const checkRoute = () => scopes.forEach(scope => assertPopupScope(owner,scope));
        const navigationIndex = name === 'goto' ? 1 : 0;
        const defaultNavigation = native === owner && navigationMethods.has(name) && args[navigationIndex]?.waitUntil === undefined;
        if (defaultNavigation) args[navigationIndex] = {...args[navigationIndex],waitUntil:'commit'};
        if (isLocator && name === 'waitFor') args[0] = conditionOptions(args[0]);
        if (isPage && pageConditionWaits.has(name)) args[1] = conditionOptions(args[1]);
        if (isPage && name === 'waitForEvent') args[1] = conditionOptions(typeof args[1] === 'function' ? {predicate:args[1]} : args[1]);
        if (isPage && name === 'waitForFunction') args[2] = conditionOptions(args[2]);
        if (isPage && typeof args[0] === 'string' && (selectorMethods.has(name) || name === 'dragAndDrop') && actions.has(name)) {
          const index = selectorActionsWithValue.has(name) ? 2 : 1;
          if (args[index]?.strict === undefined) args[index] = {...args[index],strict:true};
        }
        if(name === 'setInputFiles'){
          const index=isPage ? 1 : 0;
          if(typeof args[index] === 'string' || Array.isArray(args[index]) && args[index].every((entry: RuntimeValue) => typeof entry === 'string'))args[index]=transform(args[index],true);
        }
        if (name === 'locator' && typeof args[0] === 'string') {
          const popupScope = popupScopeFor(args[0]);
          if (popupScope) assertPopupScope(owner,popupScope);
          const resolved=repositoryTarget(args[0]);
          if (popupScope || semanticSelector.test(resolved)) {
            const found=repositoryLocator(native,resolved);
            const result=wrapPage(args[1] ? found.filter(args[1]) : found,owner,framePath);
            return markPopupScope(result,...scopes,popupScope);
          }
          args[0]=resolved;
        }
        if (isPage && selectorMethods.has(name) && typeof args[0] === 'string') {
          const popupScope = popupScopeFor(args[0]);
          if (popupScope) assertPopupScope(owner,popupScope);
          args[0]=repositoryTarget(args[0]);
          if (popupScope || semanticSelector.test(args[0])) {
            const found=markPopupScope(wrapPage(repositoryLocator(native,args[0]),owner),...scopes,popupScope);
            if(name === 'waitForSelector')return (async () => {
              await found.waitFor(args[1]);
              return ['hidden','detached'].includes(args[1]?.state) ? null : found.elementHandle({timeout:args[1]?.timeout});
            })();
            const invoke = () => (found as RuntimeValue)[name](...args.slice(1));
            return invoke();
          }
        }
        if (isPage && name === 'goto' && typeof args[0] === 'string') args[0]=url(args[0]);
        const invoke = () => {
          let nextFramePath = framePath;
          let nextOwnerSelector: string | undefined;
          if (name === 'locator' && !isLocator && typeof args[0] === 'string' && !args[1]) nextOwnerSelector=args[0];
          if (name === 'frameLocator') {
            const selectors = isLocator ? ownerSelector ? [ownerSelector,args[0]] : [] : [args[0]];
            nextFramePath = framePath && selectors.length && selectors.every(selector => typeof selector === 'string') ? [...framePath,...selectors] : null;
          } else if (name === 'contentFrame') {
            nextFramePath = framePath && ownerSelector ? [...framePath,ownerSelector] : null;
          } else if (['owner','frame','mainFrame','parentFrame'].includes(name) || isFrameLocator && !isPage && !isLocator && ['first','last','nth'].includes(name)) {
            nextFramePath = null;
          }
          if (isLocator && (actions.has(name) || scopedCalls.has(name))) {
            checkRoute();
            if (framePath?.length) return framePolicy.run(owner,framePath,native,name,args,actions.has(name),checkRoute);
          }
          const result=method.apply(native,args);
          const wrapResult = (value: RuntimeValue) => {
            const wrapped = wrapPage(value,owner,nextFramePath,nextOwnerSelector);
            if (scopes.length && wrapped && typeof wrapped === 'object' && recordedScopes.has(wrapped)) markPopupScope(wrapped,...scopes);
            return wrapped;
          };
          return result && typeof result.then === 'function' ? result.then(wrapResult) : wrapResult(result);
        };
        if (native === owner && navigationMethods.has(name)) return Promise.resolve(invoke()).then(async result => {
          framePolicy.rememberOrigin(owner);
          if (defaultNavigation) await readiness(owner).afterNavigation();
          return result;
        });
        if ((isLocator || isPage) && actions.has(name) || inputDevices.has(target) && directInputActions.has(name)) return runAction(owner,args.at(-1),invoke);
        return invoke();
      };
    }});
    if (isLocator && framePath !== null) recordedScopes.set(proxy,{page:owner,framePath});
    originals.set(proxy,target);proxies.set(target,proxy);return proxy;
  };
  // Resolve expected data at the matcher boundary, after unwrapping the actual
  // locator/page. Native, negated, soft and polling checks retain their normal
  // Playwright behavior while using the same scoped values as recorded inputs.
  const wrapMatchers = (matchers: RuntimeValue, subject?: RuntimeValue): RuntimeValue => new Proxy(matchers,{get(target,key) {
    const value=Reflect.get(target,key,target);
    if (['not','resolves','rejects'].includes(String(key)) && value && typeof value === 'object') return wrapMatchers(value,subject);
    return typeof value === 'function' && /^to[A-Z]/.test(String(key))
      ? (...args: RuntimeValue[]) => {
        const scope=recordedScopes.get(subject);
        const invoke = () => {
          const guards = guardedRepositoryLocators.get(subject) || [];
          const verify = () => guards.forEach(guard => assertPopupScope(scope?.page || page,guard));
          verify();
          const result = value.apply(target,args.map(argument => transform(argument,true)));
          return guards.length && result && typeof result.then === 'function' ? result.then((output: RuntimeValue) => { verify(); return output; }) : result;
        };
        const timeout = args.at(-1)?.timeout;
        return scope?.framePath.length ? framePolicy.withFrame(scope.page,scope.framePath,timeout > 0 ? timeout : executionOptions.assertionTimeout,invoke) : invoke();
      } : value;
  }});
  const wrapExpect = (native: RuntimeValue): RuntimeValue => new Proxy(native,{
    apply(target,receiver,args) {return wrapMatchers(Reflect.apply(target,receiver,args.map(value => transform(value))),args[0]);},
    get(target,key) {
      const value=Reflect.get(target,key,target);
      if (['poll','soft'].includes(String(key)) && typeof value === 'function') return (...args: RuntimeValue[]) => wrapMatchers(value.apply(target,args.map(argument => transform(argument))),args[0]);
      if (key === 'configure' && typeof value === 'function') return (...args: RuntimeValue[]) => wrapExpect(value.apply(target,args));
      return value;
    }
  });
  const expect = wrapExpect(playwrightExpect.configure({timeout:executionOptions.assertionTimeout}));
  const activate = (next: Page) => { page=next; onPageChange(wrapPage(next)); };
  // hellotest.tab-identity.v1: unknown query data and SPA routes are retained.
  const canonicalAutomationTabUrl = (value: string): string | undefined => {
    if (typeof value !== 'string' || value.length > 16384) return;
    let url: URL; try { url=new URL(value); } catch { return; }
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) return;
    const amazon=/(?:^|\.)amazon\.(?:com|ca|in|de|fr|it|es|nl|se|pl|sg|ae|sa|ie|co\.uk|co\.jp|com\.au|com\.br|com\.mx|com\.tr|com\.be|co\.za)$/.test(url.hostname);
    const marketing=new Set(['gclid','dclid','fbclid','msclkid','mc_cid','mc_eid','_ga','_gl']);
    const amazonTracking=new Set(['qid','ref','ref_','sr','sprefix','crid','dib','dib_tag','tag','linkcode','linkid','camp','creative','creativeasin','ascsubtag']);
    const normalize=(query: URLSearchParams): string => {
      for (const key of new Set(query.keys())) {
        const normalized=key.toLowerCase();
        if (normalized.startsWith('utm_') || marketing.has(normalized) || amazon && (amazonTracking.has(normalized) || /^(?:pd|pf)_rd_/.test(normalized))) query.delete(key);
      }
      query.sort(); return query.toString();
    };
    url.search=normalize(url.searchParams);
    const hashQuery=url.hash.indexOf('?');
    if (/^#!?\//.test(url.hash) && hashQuery>=0) {
      const query=normalize(new URLSearchParams(url.hash.slice(hashQuery+1)));
      url.hash=url.hash.slice(0,hashQuery)+(query ? '?'+query : '');
    }
    return url.href;
  };
  const prepareTab = async (candidate: Page) => {
    await readiness(candidate).afterNavigation();
    if (candidate.isClosed()) throw new Error('The selected browser tab closed before it became active.');
    framePolicy.rememberOrigin(candidate);
  };
  const findTab = async (target: RuntimeValue, prepare?: (candidate: Page) => Promise<void>): Promise<Page> => {
    if (target && typeof target === 'object' && target.identity !== undefined) {
      const expected=target.identity?.schema==='hellotest.tab-identity.v1' && canonicalAutomationTabUrl(text(target.identity.url));
      if (!expected) throw new Error('Unsupported or invalid browser tab identity. No tab selection was performed.');
      if (target.opener !== undefined && target.opener !== 'current') throw new Error('Unsupported browser tab opener. No tab selection was performed.');
      const opener=target.opener==='current' ? page : undefined;
      const openerUrl=opener && canonicalAutomationTabUrl(opener.url());
      if (opener && (!openerUrl || new URL(openerUrl).origin!==new URL(expected).origin))
        throw new Error('The recorded popup URL does not share the opener’s origin. No tab selection was performed.');
      if (target.url && canonicalAutomationTabUrl(text(target.url))!==expected) throw new Error('Conflicting browser tab URLs. No tab selection was performed.');
      const matching=async (): Promise<Page[]> => {
        const pages=context.pages().filter(candidate=>!candidate.isClosed() && canonicalAutomationTabUrl(candidate.url())===expected);
        if (!opener) return pages;
        const owners=await Promise.all(pages.map(candidate=>candidate.opener().catch(()=>null)));
        return pages.filter((candidate,index)=>owners[index]===opener && !candidate.isClosed() && canonicalAutomationTabUrl(candidate.url())===expected);
      };
      let reviewedPage: Page | undefined;
      try { await playwrightExpect.poll(async ()=>{
        const matches=await matching();
        if (matches.length>1) return 'ambiguous';
        const candidate=matches[0];
        if (!candidate || target.title && !(await candidate.title().catch(()=> '')).includes(text(target.title))) return 'pending';
        reviewedPage=candidate;
        return 'ready';
      },{timeout:executionOptions.navigationTimeout}).not.toBe('pending'); }
      catch { throw new Error('No browser tab reached its reviewed semantic identity. No tab selection was performed.'); }
      if (reviewedPage) await prepare?.(reviewedPage);
      const matches=await matching();
      if (!reviewedPage || matches.length!==1 || matches[0]!==reviewedPage || opener && opener!==page)
        throw new Error('No unique browser tab matches its reviewed semantic identity. No tab selection was performed.');
      return reviewedPage;
    }
    if (target && typeof target === 'object' && target.opener !== undefined) throw new Error('Browser tab opener requires a reviewed tab identity.');
    const matchesUrl = (actual: string, expected: string): boolean => {
      if (!/^https?:\/\//i.test(expected)) return actual.includes(expected);
      try { const value=new URL(actual),reviewed=new URL(expected);return value.origin===reviewed.origin && value.pathname===reviewed.pathname
        && (!reviewed.search || value.search===reviewed.search) && (!reviewed.hash || value.hash===reviewed.hash); } catch { return false; }
    };
    let pages=context.pages(); if (target === 'current' || target?.current) { await prepare?.(page); return page; }
    if (typeof target === 'object' && Number.isSafeInteger(target.index) && target.index === pages.length && target.url) {
      await context.waitForEvent('page',{timeout:executionOptions.navigationTimeout}); pages=context.pages();
    }
    if (target === undefined || target === null || target === 'latest' || target?.latest) { const latest=pages.at(-1); if (!latest) throw new Error('No browser tab is open'); await prepare?.(latest); return latest; }
    const matchesSelector = async (candidate: Page) => {
      if (candidate.isClosed()) return false;
      if (typeof target !== 'object') return matchesUrl(candidate.url(),text(target));
      if (!target.url && !target.title) return false;
      return (!target.url || matchesUrl(candidate.url(),text(target.url)))
        && (!target.title || (await candidate.title().catch(() => '')).includes(text(target.title)));
    };
    const selectedByIdentity = async () => {
      const open = context.pages();
      const matches = await Promise.all(open.map(matchesSelector));
      return open.filter((_candidate,index) => matches[index]);
    };
    let found, byIdentity = false;
    if (typeof target === 'number' || /^\d+$/.test(String(target))) found=pages[Number(target)];
    else if (typeof target === 'object' && target.index !== undefined) found=pages[target.index];
    else if (target === 'first') found=pages[0];
    else {
      const matches = await selectedByIdentity();
      if (matches.length > 1) throw new Error('More than one browser tab matches the requested URL or title.');
      found = matches[0]; byIdentity = true;
    }
    if (!found) throw new Error('Requested browser tab was not found');
    if (typeof target === 'object' && target.index !== undefined && target.url && found.url() === 'about:blank')
      await found.waitForURL(url => matchesUrl(url.href,text(target.url)),{waitUntil:'commit',timeout:executionOptions.navigationTimeout});
    await prepare?.(found);
    if (byIdentity && prepare) {
      const current = await selectedByIdentity();
      if (current.length !== 1 || current[0] !== found) throw new Error('The browser tab URL or title no longer identifies one page.');
    }
    if (typeof target === 'object' && target.index !== undefined
      && (target.url && !matchesUrl(found.url(),text(target.url)) || target.title && !(await found.title()).includes(text(target.title))))
      throw new Error('Requested browser tab does not match its reviewed URL or title. No tab selection was performed.');
    return found;
  };
  const interact = <T>(action: () => T, options?: RuntimeValue) => runAction(page,actionOptions(options),action);
  const resolveRecordedTarget = async (locators: readonly Locator[], timeout = executionOptions.actionTimeout): Promise<Locator> => {
    if (!Array.isArray(locators) || locators.length < 2 || locators.length > 4) throw new Error('Recorded locator resolution requires two to four captured locators.');
    const scope = recordedScopes.get(locators[0]);
    if (scope?.page !== page || !locators.every(locator => {
      const candidateScope = recordedScopes.get(locator);
      return candidateScope?.page === scope.page && candidateScope.framePath.length === scope.framePath.length
        && candidateScope.framePath.every((selector,index) => selector === scope.framePath[index]);
    })) throw new Error('Recorded locator candidates must belong to the same document in the current browser page.');
    const deadline = performance.now() + (timeout > 0 ? timeout : executionOptions.actionTimeout);
    let issue = 'Recorded locator candidates could not be verified within the action timeout.';
    let observedConflict = false;
    while (performance.now() < deadline) {
      const present: Array<{locator: Locator; count: number}> = [];
      for (const locator of locators) {
        if (performance.now() >= deadline) break;
        const count = await locator.count();
        if (count) present.push({locator,count});
      }
      if (performance.now() >= deadline) break;
      if (!observedConflict && present.length === 1 && present[0].count === 1) return present[0].locator;
      if (present.length > 1) {
        const intersection = present.slice(1).reduce((locator, next) => locator.and(next.locator), present[0].locator);
        const count = await intersection.count();
        if (performance.now() >= deadline) break;
        if (count === 1) return intersection;
        if (!count) observedConflict = true;
      }
      if (observedConflict) issue = 'Recorded locator candidates matched different elements.';
      else if (present.length) issue = 'Recorded locator candidates matched more than one element.';
      else issue = 'No recorded locator candidate matched an element.';
      const remaining = deadline - performance.now();
      if (remaining > 0) await new Promise<void>(resolve => setTimeout(resolve, Math.min(75, remaining)));
    }
    throw new Error(issue + ' Inspect the target and record this step again.');
  };
  const keywordLocator = async (target: unknown, options?: RuntimeValue): Promise<Locator> => {
    const primary = locator(target);
    const alternatives = directRecordedLocators ? [] : repositoryRecordedFallbacks[text(target).toLowerCase()] || [];
    if (!alternatives.length) return primary;
    const main = wrapPage(primary,page);
    const scope = recordedScopes.get(main);
    const popupScope = popupScopeFor(target);
    const candidates = alternatives.map(expression => markPopupScope(wrapPage(repositoryLocator(page,text(expression)),page),popupScope))
      .filter(candidate => JSON.stringify(recordedScopes.get(candidate)?.framePath) === JSON.stringify(scope?.framePath));
    return candidates.length ? resolveRecordedTarget([main,...candidates],actionOptions(options)?.timeout) : primary;
  };
  const interactWithTarget = <T>(target: unknown, action: (target: Locator) => T, options?: RuntimeValue) =>
    interact(async () => action(await keywordLocator(target,options)),options);
  type WebNavigationOptions = NonNullable<Parameters<Page['goto']>[1]> & { timeoutMs?: number };
  const web = {
    step: (name: unknown, fn: () => Promise<unknown>) => test.step(text(name), fn),
    goto: (value: unknown, options?: WebNavigationOptions) => wrapPage(page).goto(String(value ?? ''),actionOptions(options)),
    reload: (options?: WebNavigationOptions) => wrapPage(page).reload(actionOptions(options)),
    goBack: (options?: WebNavigationOptions) => wrapPage(page).goBack(actionOptions(options)),
    goForward: (options?: WebNavigationOptions) => wrapPage(page).goForward(actionOptions(options)),
    openTab: async (value?: unknown) => { activate(await context.newPage()); if (value) await wrapPage(page).goto(String(value)); },
    switchTab: async (target: RuntimeValue) => {
      const next = await findTab(target,prepareTab);
      const opener = await next.opener().catch(() => null);
      if (opener && context.pages().includes(opener)) selectedOwnedPopups.add(next);
      await next.bringToFront();
      activate(next);
    },
    waitForCurrentTabClosed: async () => {
      const closing=page;
      if (!selectedOwnedPopups.has(closing)) throw new Error('Waiting for a recorded close requires the current owned popup.');
      if (!closing.isClosed()) await closing.waitForEvent('close',{timeout:executionOptions.navigationTimeout}).catch(error => { if (!closing.isClosed()) throw error; });
    },
    closeTab: async (target?: RuntimeValue) => {
      const closing=target===undefined || target===null ? page : await findTab(target);
      const opener = closing===page ? await closing.opener().catch(() => null) : null;
      if (!closing.isClosed()) await Promise.all([
        closing.waitForEvent('close',{timeout:executionOptions.navigationTimeout}),
        closing.close({runBeforeUnload:true})
      ]);
      if (closing===page) {
        const next=opener && !opener.isClosed() ? opener : context.pages().filter(candidate=>!candidate.isClosed()).at(-1) || await context.newPage();
        await prepareTab(next);
        activate(next);
      }
    },
    tabs: async () => Promise.all(context.pages().map(async (candidate,index) => ({index,title:await candidate.title(),url:candidate.url(),active:candidate===page}))),
    click: (target: unknown, options?: RuntimeValue) => interactWithTarget(target,element => element.click(actionOptions(options)),options),
    hover: (target: unknown, options?: RuntimeValue) => interactWithTarget(target,element => element.hover(actionOptions(options)),options),
    dblclick: (target: unknown, options?: RuntimeValue) => interactWithTarget(target,element => element.dblclick(actionOptions(options)),options),
    rightClick: (target: unknown, options?: RuntimeValue) => interactWithTarget(target,element => element.click({...actionOptions(options),button:'right'}),options),
    fill: (target: unknown, value: unknown, options?: RuntimeValue) => interactWithTarget(target,element => element.fill(text(value),actionOptions(options)),options),
    clear: (target: unknown) => interactWithTarget(target,element => element.clear()),
    select: (target: unknown, value: unknown) => interactWithTarget(target,element => element.selectOption(text(value))),
    check: (target: unknown) => interactWithTarget(target,element => element.check()),
    uncheck: (target: unknown) => interactWithTarget(target,element => element.uncheck()),
    uploadFile: (target: unknown, value: string | string[]) => interactWithTarget(target,element => element.setInputFiles(Array.isArray(value) ? value.map(text) : text(value))),
    uploadLocalFile: (target: unknown, value: string | string[]) => interactWithTarget(target,element => element.setInputFiles(Array.isArray(value) ? value.map(text) : text(value))),
    uploadRemoteFile: async (target: unknown, value: unknown) => {
      const response = await request.get(url(value)); expect(response.ok()).toBeTruthy();
      const buffer = await response.body();
      await interactWithTarget(target,element => element.setInputFiles({name:'download',mimeType:response.headers()['content-type'] || 'application/octet-stream',buffer}));
    },
    press: (target: unknown, value: unknown) => target ? interactWithTarget(target,element => element.press(text(value))) : interact(() => page.keyboard.press(text(value))),
    drag: (from: unknown, to: unknown) => interact(async () => (await keywordLocator(from)).dragTo(await keywordLocator(to))),
    scroll: (deltaX?: RuntimeValue, deltaY?: RuntimeValue, options: Record<string,RuntimeValue> = {}) => {
      const amount=Number(options.amount || 500), direction=options.direction;
      const x=Number(options.deltaX ?? deltaX ?? (direction === 'left' ? -amount : direction === 'right' ? amount : 0));
      const y=Number(options.deltaY ?? deltaY ?? (direction === 'up' ? -amount : direction === 'left' || direction === 'right' ? 0 : amount));
      return interact(() => page.mouse.wheel(x,y));
    },
    wait: (value: unknown) => page.waitForTimeout(Number(text(value))), waitForTimeout: (value: unknown) => page.waitForTimeout(Number(text(value))), resolve:text, capture,
    waitForLoadState: (state: 'load' | 'domcontentloaded' | 'networkidle' | 'commit', options?: { timeout?: number; timeoutMs?: number }) => page.waitForLoadState(state === 'commit' ? 'domcontentloaded' : state,conditionOptions(actionOptions(options))),
    waitForRecordedReadiness: async () => {
      await readiness(page).afterNavigation();
      await readiness(page).beforeAction(executionOptions.actionTimeout);
    },
    resolveRecordedTarget: (locators: readonly Locator[]): Promise<Locator> => resolveRecordedTarget(locators),
    waitForRecordedTarget: async (target: Locator, condition: 'attached' | 'visible' | 'visible-enabled' | 'editable') => {
      if (typeof target?.waitFor !== 'function' || !['attached','visible','visible-enabled','editable'].includes(condition)) {
        throw new Error('Recorded target readiness requires a locator and a known action condition.');
      }
      const timeout = executionOptions.actionTimeout;
      const deadline = performance.now() + timeout;
      const remaining = () => {
        const ms = Math.ceil(deadline-performance.now());
        if (ms <= 0) throw new Error('The recorded target did not become ' + condition + ' within ' + timeout + ' ms.');
        return ms;
      };
      await target.waitFor({state:'attached',timeout:remaining()});
      if (condition==='attached') return;
      await target.waitFor({state:'visible',timeout:remaining()});
      if (condition==='editable') await expect(target).toBeEditable({timeout:remaining()});
      if (condition==='visible-enabled') await expect(target).toBeEnabled({timeout:remaining()});
    },
    expectVisible: (target: unknown) => expect(locator(target)).toBeVisible(), expectHidden: (target: unknown) => expect(locator(target)).toBeHidden(), expectText: (target: unknown, value?: unknown, options: {match?: string} = {}) => value === undefined || value === null ? expect(page.locator("body")).toContainText(text(target)) : options.match === "equals" ? expect(locator(target)).toHaveText(text(value)) : expect(locator(target)).toContainText(text(value)), expectValue: (target: unknown, value: unknown, options: {match?: string} = {}) => options.match === "equals" ? expect(locator(target)).toHaveValue(text(value)) : expect.poll(() => locator(target).inputValue()).toContain(text(value)), expectEnabled: (target: unknown) => expect(locator(target)).toBeEnabled(),
    expectUrl: (value: unknown, options?: {timeoutMs?: number; match?: 'contains' | 'equals'}) => {
      const expected = text(value);
      return page.waitForURL(url => options?.match === 'equals' ? url.href === expected : url.href.includes(expected), {
        waitUntil:'commit', timeout:options?.timeoutMs ?? executionOptions.assertionTimeout
      });
    },
    text: (target: unknown) => locator(target).innerText(), value: (target: unknown) => locator(target).inputValue(), captureText: async (target: unknown, key: unknown) => capture(key, await locator(target).innerText()), screenshot: (name?: unknown) => page.screenshot({path:text(name || 'automation') + '.png'}),
    aiStep: async () => { throw new Error('Build this instruction before exporting it.'); }
  };
  const readJsonPath = (body: RuntimeValue, path: unknown): RuntimeValue => {
    const query=String(path || '$').trim();if(!query.startsWith('$'))throw new Error('JPath must start with $');
    if(query==='$')return body;
    if(queryJsonPath)return queryJsonPath(body,query);
    return query.replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean).reduce((value,key) => value?.[key],body);
  };
  let lastResponse: {status:number;headers:Record<string,string>;body:RuntimeValue;durationMs:number} | undefined;
  ${portableApiPathParameters}
  const captureResponse = (body: RuntimeValue, outputs: {parameter:string;path:string}[], headers: Record<string,string> = {}) => {
    const values = outputs.map(({parameter,path}) => {
      const resolved = text(path);
      const header = /^header:([a-z][a-z0-9_-]*)$/i.exec(resolved)?.[1]?.toLowerCase();
      const reserved = header && /(?:^|[-_])(?:cookie|authorization|token|secret|credential|password|api[-_]?key|csrf)(?:$|[-_])/.test(header);
      const value = header ? !reserved && Object.hasOwn(headers,header) ? headers[header] : undefined : readJsonPath(body,resolved);
      if (value === undefined) throw new Error('Required response capture ' + parameter + ' was not found at ' + path + '.');
      const key = keyOf(parameter);
      const serialized = value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
      return {key:/^[tsr]\./.test(key) ? key : 'r.'+key,value,serialized};
    });
    for (const {key,serialized} of values) capture(key,serialized);
    return values[0]?.value;
  };
  const api = {
    request: async (input: RuntimeValue) => {
      const authoredUrl = typeof input === 'string' ? input : String(input.url || '');
      const spec = typeof input === 'string' ? {method:'GET'} : resolve(Object.fromEntries(Object.entries(input).filter(([key]) => !['url','auth','captures','validations'].includes(key))));
      const headers = new Headers();
      const pairs = (value: RuntimeValue): [string,string][] => Array.isArray(value) ? value.map(row => [row.key,row.value]) : Object.entries(value || {});
      for (const [key,value] of pairs(spec.headers)) headers.set(key,value);
      const endpoint = url(expandApiPathParameters(authoredUrl,text));
      const target = new URL(endpoint,'http://qaira-relative.invalid');
      for (const [key,value] of pairs(spec.query || spec.query_params)) target.searchParams.append(key,value);
      const auth = typeof input === 'object' ? input.auth : undefined;
      if (auth?.type && auth.type !== 'none') {
        const reference = String(auth.credentialReference || auth.credential_reference || '');
        const key = keyOf(reference);
        const secret = /^[tsr]\./.test(key) ? params[key] : params['r.'+key] || params['t.'+key] || process.env[reference];
        if (!secret) throw new Error('Configure the API authentication credential reference in QAIRA_DATA_JSON or its named environment variable.');
        if (auth.type === 'api_key' && auth.location === 'query') target.searchParams.append(text(auth.key_name || 'api_key'),secret);
        else if (auth.type === 'api_key') headers.set(text(auth.key_name || 'Authorization'),secret);
        else headers.set('authorization',(auth.type === 'basic' ? 'Basic ' : 'Bearer ') + secret);
      }
      const cookies = pairs(spec.cookies);
      if (cookies.length) headers.set('cookie',cookies.map(([key,value]) => key + '=' + value).join('; '));
      const bodyMode = spec.bodyMode || spec.body_mode; const start = Date.now();
      const method = String(spec.method || 'GET').toUpperCase();
      const requestBody = !['GET','HEAD'].includes(method) && bodyMode !== 'none' ? spec.body : undefined;
      const contentTypes: Record<string,string> = {json:'application/json',form:'application/x-www-form-urlencoded;charset=UTF-8',xml:'application/xml',text:'text/plain;charset=UTF-8'};
      if (requestBody && contentTypes[bodyMode] && !headers.has('content-type')) headers.set('content-type',contentTypes[bodyMode]);
      const address = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(endpoint) ? target.href : endpoint.split(/[?#]/,1)[0] + target.search + target.hash;
      const response = await request.fetch(address, {method,headers:Object.fromEntries(headers),timeout:spec.timeoutMs || spec.timeout_ms || 30000,maxRedirects:(spec.followRedirects ?? spec.follow_redirects) === false ? 0 : 20,maxRetries:0,...(requestBody ? {data:requestBody} : {})});
      const raw = await response.text(); let body; try { body = JSON.parse(raw); } catch { body = raw; }
      lastResponse = {status:response.status(),headers:response.headers(),body,durationMs:Date.now()-start}; return lastResponse;
    },
    expectStatus: (expected: unknown) => expect(lastResponse?.status).toBe(Number(text(expected))), expectJson: (path: unknown, value: unknown) => expect(readJsonPath(lastResponse?.body,text(path))).toEqual(value),
    captureResponse,
    capture: (path: unknown,key: unknown) => captureResponse(lastResponse?.body,[{parameter:String(key),path:String(path)}],lastResponse?.headers)
  };
  return {web,api,capture,readJsonPath,text,locator,expect,wrapPage,setParameterBindingsMode,start};
}
`;
function runtimeForUsage(usage) {
    let source = runtime;
    if (!usage.web) {
        const start = source.indexOf("  const activate = ");
        const end = source.indexOf("  const readJsonPath = ", start);
        source = source.slice(0, start) + "  const web = undefined;\n" + source.slice(end);
    }
    if (!usage.api) {
        const start = source.indexOf("  let lastResponse:");
        const end = source.indexOf("  return {web,api,", start);
        source = source.slice(0, start) + "  const api = undefined;\n" + source.slice(end);
    }
    if (!usage.readJsonPath) {
        const start = source.indexOf("  const readJsonPath = ");
        const end = source.indexOf("  const api = undefined;", start);
        source = source.slice(0, start) + "  const readJsonPath = undefined;\n" + source.slice(end);
    }
    return source;
}
function exportValidation(validation) {
    if (validation.kind !== "json_path" && validation.kind !== "header")
        return buildApiValidationAssertionCode(validation, "response");
    const expression = validation.kind === "header" ? `response.headers[${JSON.stringify((validation.target || "").toLowerCase())}]` : `readJsonPath(response.body,${JSON.stringify(validation.target || "$")})`;
    const raw = validation.expected || "";
    let expected = JSON.stringify(raw);
    if (validation.kind === "json_path") {
        if (apiAssertionParameterExpression(raw)) expected = `parseApiExpected(${apiAssertionParameterExpression(raw)})`;
        else {
        try {
            expected = JSON.stringify(JSON.parse(raw));
        }
        catch { }
        }
    }
    const operator = validation.operator || "eq";
    if (operator === "exists")
        return `expect(${expression}).toBeDefined();`;
    if (operator === "matches")
        return `expect(String(${expression})).toMatch(new RegExp(${JSON.stringify(raw)}));`;
    const methods = { eq: "toEqual", ne: "not.toEqual", contains: "toContain", lt: "toBeLessThan", lte: "toBeLessThanOrEqual", gt: "toBeGreaterThan", gte: "toBeGreaterThanOrEqual" };
    return `expect(${expression}).${methods[operator] || "toEqual"}(${expected});`;
}
export function createPlaywrightExecutionOptions(runtimeSettings = {}) {
    const timeout = (key, fallback, min, max) => {
        const value = Number.parseInt(String(runtimeSettings[key] ?? ""), 10);
        return Math.min(max, Math.max(min, Number.isFinite(value) ? value : fallback));
    };
    const mode = (key, allowed) => allowed.includes(String(runtimeSettings[key])) ? String(runtimeSettings[key]) : "off";
    const executionOptions = { actionTimeout: timeout("action_timeout_ms", 5000, 250, 120000), navigationTimeout: timeout("navigation_timeout_ms", 30000, 1000, 600000), assertionTimeout: timeout("assertion_timeout_ms", 10000, 250, 120000), timeout: timeout("run_timeout_seconds", 1800, 60, 21600) * 1000,
        domcontentloadedWait: timeout("domcontentloaded_wait_ms", 5000, 0, 60000), networkIdleWait: timeout("network_idle_wait_ms", 1500, 0, 30000),
        video: mode("video_mode", ["off", "on", "retain-on-failure", "on-first-retry"]), trace: mode("trace_mode", ["off", "on", "retain-on-failure", "on-first-retry"]), screenshotOnSuccess: runtimeSettings.screenshot_on_success !== false, screenshotOnFailure: runtimeSettings.screenshot_on_failure !== false };
    return executionOptions;
}
/** One deterministic emitter for UI downloads and backend-issued artifacts. It never executes saved source. */
export function buildPlaywrightArtifact({ testCase, steps, rows: data = [{}], sectionRows, objects = {}, repositoryIssues = {}, repositoryPageScopes = {}, repositoryRecordedFallbacks = {}, baseURL = "", executionOptions = createPlaywrightExecutionOptions(), plainText = value => String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(), formatSource = code => code }) {
    sectionRows ||= data.map(row => steps.map(() => ({ ...row })));
    const sectionOptions = step => String(step.automation_code || step.action || "").match(/^\s*\/\/\s*@hellotest-options\s+([^\n]+)/i)?.[1].split(/\s+/) || [];
    const startsBrowser = steps.some(step => !["api","android","ios"].includes(step.step_type) && !sectionOptions(step).includes("skip"));
    const firstStep = steps.find(step => !sectionOptions(step).includes("skip"));
    const firstSource = firstStep && !["api","android","ios"].includes(firstStep.step_type) ? firstStep.automation_code : null;
    const literal = leadingLiteralPageNavigation(firstSource);
    const leadingNavigation = literal?.includes("@") && !usesExpressionParameterBindings(firstSource) ? null : literal;
    const runtimeUsage = automationExportRuntimeUsage(steps.filter(step => !sectionOptions(step).includes("skip")).map(step => step.step_type === "api" ? "api.request();" : step.automation_code));
    const artifactRuntime = runtimeForUsage(runtimeUsage);
    const hookIssue = hasConfiguredCaseExecutionHooks(testCase.execution_hooks)
        ? "This case has linked Before/After cases. Execute it with the case runner, or include their saved setup and cleanup in this standalone suite before running it."
        : "";
    const usesRouteHash = Object.values(repositoryPageScopes).some(scope => scope.routeHash);
    const extraImports = usesRouteHash ? ["import { createHash } from 'node:crypto';"] : [];
    const dependencies = [], issues = [];
    if (hookIssue) issues.push(hookIssue);
    if (!steps.length)
        issues.push('This automation case has no executable sections. Build or author its sections before running the exported test.');
    let usesSchema = false, usesJsonPath = false;
    const lines = steps.map((step, sectionIndex) => {
        const options = sectionOptions(step);
        const skipped = options.includes("skip");
        let apiSpec = null, requestIssue = "";
        if (step.step_type === "api" && !skipped) {
            try {
                apiSpec = parseApiRequestSource(JSON.stringify(step.api_request));
            }
            catch (error) {
                requestIssue = error instanceof Error ? error.message : "Save an executable API request before exporting this section.";
            }
        }
        if (apiSpec) {
            usesSchema ||= Boolean(apiSpec.validations?.some(validation => validation.kind === "json_schema"));
            usesJsonPath ||= Boolean(apiSpec.captures?.length || apiSpec.validations?.some(validation => validation.kind === "json_path"));
        }
        const source = apiSpec ? [`const response = await api.request(${JSON.stringify(apiSpec)});`, ...(apiSpec.validations || []).map(validation => exportValidation(validation).replace(/"(?:\\.|[^"\\])*"/g, literal => /@[tsr]\./i.test(JSON.parse(literal)) ? `text(${literal})` : literal)), ...(apiSpec.captures?.length ? [`api.captureResponse(response.body, ${JSON.stringify(apiSpec.captures)}, response.headers);`] : [])].join("\n") : step.automation_code?.trim();
        const native = step.step_type === "android" || step.step_type === "ios";
        const prepared = native || skipped || requestIssue ? { code: "", imports: [], dependencies: [], issue: undefined } : prepareAutomationExportSource(source || "", sectionIndex, { typescript: true });
        extraImports.push(...prepared.imports);
        dependencies.push(...prepared.dependencies);
        if (prepared.issue)
            issues.push(`Section ${step.step_order} (${step.id}): ${prepared.issue}`);
        if (requestIssue)
            issues.push(`Section ${step.step_order} (${step.id}): ${requestIssue}`);
        if (native && !skipped)
            issues.push(`Section ${step.step_order} (${step.id}) requires the Appium runner; Playwright cannot execute native mobile instructions.`);
        let code = requestIssue ? `throw new Error(${JSON.stringify(`Standalone export blocked: ${requestIssue}`)});` : native ? `throw new Error(${JSON.stringify("Native mobile section requires the Appium runner: " + plainText(step.action))});` : prepared.code || `throw new Error(${JSON.stringify("Build this section before execution: " + plainText(step.action))});`;
        if (skipped)
            code = "return; // Skipped section";
        else if (options.includes("optional"))
            code = "try {\n" + code + "\n} catch (error) { console.warn('Optional section failed', error instanceof Error ? error.message : String(error)); }";
        const name = plainText(step.action) || "Section " + step.step_order;
        const region = `${step.step_order}. ${name}${step.group_name ? " · " + step.group_name : ""}`.replace(/[\r\n\u2028\u2029]/g, " ");
        const screenshot = step.step_type === "web" && !skipped;
        // Never indent physical source lines: whitespace inside multiline literals is data.
        const section = `await test.step(${JSON.stringify(name)}, async () => {\n${formatSource(code)}\n});`;
        const executed = screenshot ? `try {\n${section}\n  if (executionOptions.screenshotOnSuccess) await attachScreenshot(${JSON.stringify(`section-${step.step_order}-completed`)});\n} catch (error) {\n  if (executionOptions.screenshotOnFailure${options.includes("screenshotOnFailure") ? " || true" : ""}) await attachScreenshot(${JSON.stringify(`section-${step.step_order}-failed`)});\n  throw error;\n}` : section;
        const directRecordedLocators = /^\/\/ Keyword: /m.test(source || "") && /\bawait\s+web\.waitForRecordedTarget\s*\(/.test(source || "");
        return `  // #region ${region}\n  // Section ${String(step.step_order).replace(/[\r\n]/g, " ")} [${String(step.id).replace(/[\r\n]/g, " ")}]\n  for (const key of Object.keys(params)) delete params[key];\n  Object.assign(params,sectionRows[iteration][${sectionIndex}],overrides,captured);\n  setParameterBindingsMode(${step.step_type !== "api" && usesExpressionParameterBindings(step.automation_code)}${directRecordedLocators ? ", true" : ""});\n${executed}\n  // #endregion`;
    });
    const schemaSupport = usesSchema ? "import Ajv from 'ajv';\nconst ajv = new Ajv();\nconst validateJsonSchema = (body: unknown, schema: object) => ({valid: Boolean(schema && typeof schema === 'object' && !Array.isArray(schema) && Object.keys(schema).length && ajv.validate(schema,body))});\n" : "";
    const exportNotes = [...new Set(dependencies)].filter(module => !module.startsWith("node:")).map(module => /^\.{0,2}\//.test(module) ? `// External helper file required: ${module.replace(/[\r\n]/g, " ")} — copy it to the matching path beside this spec; its source was not included in the saved section.` : `// External dependency: ${module.replace(/[\r\n]/g, " ")} — install this package before running the spec.`).concat([...issues, ...Object.values(repositoryIssues)].map(issue => `// Export limitation: ${issue.replace(/[\r\n]/g, " ")}`)).join("\n");
    return `// Save as automation.spec.ts. Install: npm i -D @playwright/test@${PLAYWRIGHT_ARTIFACT_RUNTIME_VERSION} typescript @types/node${usesSchema ? " ajv" : ""}${usesJsonPath ? " jsonpath-plus" : ""}\n// Browser setup: npx playwright install chromium\n// Type check: npx tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler automation.spec.ts\n// Run: npx playwright test automation.spec.ts\n// Override missing/private values with QAIRA_DATA_JSON='{"t.secret":"..."}'.\n${exportNotes}\nimport { test, expect as playwrightExpect, type Page, type Locator, type Frame, type ElementHandle, type JSHandle, type Request as PlaywrightRequest, type APIRequestContext, type BrowserContext } from '@playwright/test';\n${[...new Set(extraImports)].join('\n')}\n${usesJsonPath ? "import { JSONPath } from 'jsonpath-plus';\n" : ""}${schemaSupport}${runtimeUsage.api ? "const parseApiExpected = (value: unknown): unknown => { const input = String(value ?? ''); try { return JSON.parse(input); } catch { return input; } };\n" : ""}const queryJsonPath: ((body: RuntimeValue,path: string) => RuntimeValue) | undefined = ${usesJsonPath ? "(body,path) => JSONPath({path,json:body,eval:false,wrap:true})[0]" : "undefined"};\nconst playwrightRuntime = ${JSON.stringify({ package: "@playwright/test", version: PLAYWRIGHT_ARTIFACT_RUNTIME_VERSION })} as const;\nconst executionOptions = ${JSON.stringify(executionOptions, null, 2)} as const;\nconst startsBrowser = ${startsBrowser};\nconst leadingNavigation: string | null = ${JSON.stringify(leadingNavigation)};\ntest.use({actionTimeout:executionOptions.actionTimeout,navigationTimeout:executionOptions.navigationTimeout,video:executionOptions.video,trace:executionOptions.trace,screenshot:'off'});\ntest.setTimeout(executionOptions.timeout);\n\n// #region Test data\nconst rows: DataValues[] = ${JSON.stringify(data, null, 2)};\nconst sectionRows: DataValues[][] = ${JSON.stringify(sectionRows, null, 2)};\n// #endregion\n\n// #region Repository and Playwright bindings\nconst repository: Record<string,string> = ${JSON.stringify(objects, null, 2)};\nconst repositoryIssues: Record<string,string> = ${JSON.stringify(repositoryIssues, null, 2)};\nconst repositoryPageScopes: Record<string,{route:string;routeHash?:string}> = ${JSON.stringify(repositoryPageScopes, null, 2)};\nconst repositoryRecordedFallbacks: Record<string,string[]> = ${JSON.stringify(repositoryRecordedFallbacks, null, 2)};\nconst hashRepositoryRoute: (address: string) => string = ${usesRouteHash ? "address => createHash('sha256').update(address).digest('hex')" : "() => ''"};\n${artifactRuntime}\n// #endregion\n\nfor (const [iteration, defaults] of rows.entries()) {\n test(${JSON.stringify(testCase.title)} + ' [row ' + (iteration + 1) + ']', async (${startsBrowser ? "{page,request,context,browser,browserName}" : "{request,browserName}"},testInfo) => {\n  if (testInfo.config.version !== playwrightRuntime.version) throw new Error("This artifact requires @playwright/test@" + playwrightRuntime.version + ". Install the pinned dependency before running.");\n  const overrides = JSON.parse(process.env.QAIRA_DATA_JSON || '{}');\n  const captured: DataValues = {};\n  const params: DataValues = {...defaults,...overrides};\n${hookIssue ? `  throw new Error(${JSON.stringify(hookIssue)});\n` : ''}  const baseURL = process.env.QAIRA_BASE_URL || ${JSON.stringify(baseURL)};\n${startsBrowser ? "" : "  let page: Page | undefined;\n  const context = undefined, browser = undefined;\n"}  let playwrightPage = page;\n  const driver = undefined;\n  const {web,api,capture,readJsonPath,locator,text,expect,wrapPage,setParameterBindingsMode,start} = runtimeFor(page,request,context,params,repository,baseURL,captured,next => { page=next; playwrightPage=next; });\n  page=wrapPage(page);\n  playwrightPage=page;\n  await start();\n  const bindings = {get page(){return page;},web,api,expect,params,capture,get playwrightPage(){return playwrightPage;},driver,test,request,context,browser,browserName,testInfo};\n  const attachScreenshot = async (name: string) => {\n    try {\n      if (page && !page.isClosed()) await testInfo.attach(name,{body:await page.screenshot({type:'jpeg',quality:55,fullPage:false,scale:'css'}),contentType:'image/jpeg'});\n    } catch (error) { console.warn('Screenshot capture unavailable',error instanceof Error ? error.message : String(error)); }\n  };\n${lines.length ? lines.join("\n") : '  throw new Error("This automation case has no executable sections. Build or author its sections before running the exported test.");'}\n });\n}\n`;
}
