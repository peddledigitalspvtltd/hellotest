// The downloaded spec embeds this code and uses only public Playwright APIs.
export const portableFrameRuntime = String.raw`
function createPortableFramePolicy() {
  type Owner = { node: ElementHandle; document: JSHandle };
  type Anchor = { locator: Locator; owner: ElementHandle; frame: Frame; document: JSHandle };
  const ownersByPage = new WeakMap<Page, Map<string, Owner>>();
  const origins = new WeakMap<Page, string>();
  function originAt(address: string) {
    try { const value = new URL(address); return ['http:', 'https:'].includes(value.protocol) ? value.origin : undefined; }
    catch { return undefined; }
  }
  const invalid = () => new Error('The embedded document is no longer a unique visible same-origin frame. Inspect the current frame before continuing.');
  const rememberOrigin = (page: Page) => {
    const origin = typeof page.url === 'function' ? originAt(page.url()) : undefined;
    if (origin && !origins.has(page)) origins.set(page, origin);
  };
  async function withFrame<T>(page: Page, path: string[], timeout: number, operation: (scope: {
    frame: Frame; document: JSHandle; remaining: () => number; verify: () => Promise<void>
  }) => Promise<T>, checkAfter = true, prepareAction = false): Promise<T> {
    const origin = originAt(page.url());
    rememberOrigin(page);
    if (!origin || origins.get(page) !== origin || !path.length || path.length > 3) throw invalid();
    const end = performance.now() + timeout;
    const remaining = () => Math.max(1, Math.ceil(end - performance.now()));
    let owners = ownersByPage.get(page);
    if (!owners) { owners = new Map(); ownersByPage.set(page, owners); }
    const anchors: Anchor[] = [];
    const verify = async () => {
      if (page.isClosed() || originAt(page.url()) !== origin) throw invalid();
      for (const anchor of anchors) {
        if (anchor.frame.isDetached() || originAt(anchor.frame.url()) !== origin || await anchor.locator.count() !== 1
          || !await anchor.locator.isVisible()
          || !await anchor.locator.evaluate((element, owner) => element === owner, anchor.owner, {timeout:remaining()})
          || !await anchor.frame.evaluate(({doc, expected}) => document === doc && self.origin === expected, {doc:anchor.document,expected:origin})) throw invalid();
      }
    };
    let parent: Page | Frame = page;
    try {
      try {
        for (const [index, selector] of path.entries()) {
          if (!selector || selector.length > 2000 || /[\u0000-\u001f\u007f]/.test(selector)) throw invalid();
          const locator: Locator = parent.locator(selector);
          const key = JSON.stringify(path.slice(0,index+1));
          await locator.waitFor({state:'visible',timeout:remaining()});
          if (await locator.count() !== 1) throw invalid();
          let owner: Owner | undefined = owners.get(key);
          if (owner && !await parent.evaluate(doc => document === doc, owner.document).catch(() => false)) {
            await Promise.allSettled([owner.node.dispose(), owner.document.dispose()]);
            owners.delete(key);
            owner = undefined;
          }
          if (!owner) {
            if (owners.size >= 12) throw invalid();
            const node: ElementHandle = await locator.elementHandle({timeout:remaining()});
            if (!node) throw invalid();
            owner = {node, document:await parent.evaluateHandle(() => document)};
            owners.set(key, owner);
          }
          if (!await locator.evaluate((element, original) => element === original, owner.node, {timeout:remaining()})) throw invalid();
          const frame: Frame | null = await owner.node.contentFrame();
          if (!frame || frame.isDetached()) throw invalid();
          if (frame.url() === 'about:blank') {
            const declared = await owner.node.evaluate(node => {
              const element = node as Element;
              return {src:element.getAttribute('src'), base:element.ownerDocument.baseURI, srcdoc:element.hasAttribute('srcdoc')};
            });
            if (declared.srcdoc || declared.src && declared.src !== 'about:blank' && originAt(new URL(declared.src,declared.base).href) !== origin) throw invalid();
            await frame.waitForURL(url => {
              if (url.href === 'about:blank') return false;
              if (originAt(url.href) !== origin) throw invalid();
              return true;
            }, {waitUntil:'commit',timeout:remaining()});
          }
          if (originAt(frame.url()) !== origin || await frame.evaluate(() => self.origin) !== origin) throw invalid();
          anchors.push({locator,owner:owner.node,frame,document:await frame.evaluateHandle(() => document)});
          parent = frame;
        }
        await verify();
      } catch { throw invalid(); }
      const current = anchors.at(-1)!;
      const allowance = Math.min(500,Math.floor(remaining()/4),executionOptions.domcontentloadedWait);
      if (prepareAction && allowance > 0) {
        const probeEnd = performance.now() + allowance;
        await current.frame.waitForLoadState('domcontentloaded',{timeout:allowance}).catch(() => undefined);
        const busyBudget = Math.floor(probeEnd-performance.now());
        if (busyBudget > 0) await current.frame.locator(':root[aria-busy="true"], body[aria-busy="true"], main[aria-busy="true"], [role="main"][aria-busy="true"]').first()
          .waitFor({state:'detached',timeout:busyBudget}).catch(() => undefined);
        await verify();
      }
      const value = await operation({...current, remaining, verify});
      if (checkAfter) await verify();
      return value;
    } finally {
      await Promise.allSettled(anchors.map(anchor => anchor.document.dispose()));
    }
  }
  const values = new Set(['fill','type','press','pressSequentially','selectOption','setChecked','setInputFiles','dispatchEvent','evaluate','evaluateHandle']);
  const handleActions = new Set(['click','dblclick','tap','fill','type','press','pressSequentially','selectOption','check','uncheck','setChecked','hover','focus','blur','clear','setInputFiles','dispatchEvent','scrollIntoViewIfNeeded','selectText','evaluate','evaluateHandle','elementHandle']);
  function run(page: Page, path: string[], target: Locator, name: string, args: RuntimeValue[], action: boolean, checkRoute: () => void) {
    const settings = args.at(-1);
    const timeout = settings?.timeout > 0 ? settings.timeout : action ? executionOptions.actionTimeout : executionOptions.assertionTimeout;
    return withFrame(page,path,timeout,async scope => {
      checkRoute();
      if (!handleActions.has(name)) {
        if (action) throw invalid();
        return name === 'waitFor' && args[0]?.timeout !== 0
          ? target.waitFor({...args[0],timeout:scope.remaining()}) : (target as RuntimeValue)[name](...args);
      }
      await target.waitFor({state:'attached',timeout:scope.remaining()});
      const handle = await target.elementHandle({timeout:scope.remaining()});
      if (!handle) throw invalid();
      let returnedHandle = false;
      try {
        await scope.verify();
        checkRoute();
        if (await handle.ownerFrame() !== scope.frame || !await handle.evaluate((node, doc) => node.ownerDocument === doc, scope.document)) throw invalid();
        if (name === 'elementHandle') { returnedHandle = true; return handle; }
        if (name === 'blur') return await handle.evaluate(node => { if (node instanceof HTMLElement) node.blur(); });
        const method = name === 'pressSequentially' ? 'type' : name === 'clear' ? 'fill' : name;
        const callArgs = name === 'clear' ? ['', ...args] : [...args];
        if (action && !['focus','dispatchEvent'].includes(name)) {
          const index = Number(name === 'clear' || values.has(name));
          const options = callArgs[index];
          if (!options || options.timeout !== 0) callArgs[index] = {...options,timeout:scope.remaining()};
        }
        return await (handle as RuntimeValue)[method](...callArgs);
      } finally {
        if (!returnedHandle) await handle.dispose().catch(() => undefined);
      }
    }, !action && name !== 'elementHandle', action);
  }
  return {rememberOrigin, withFrame, run};
}
`;
