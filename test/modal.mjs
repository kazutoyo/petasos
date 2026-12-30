// Regression tests for #11: React Native <Modal> (ModalHostView / RCTModalHostView)
// on real Hermes + Fabric + Skia host for both iOS and Android.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {inflateSync} from 'node:zlib';
import {requireHost, testerIn} from '../src/host.mjs';

function pngPixel(file, x, y) {
  const buf = readFileSync(file);
  let width = 0, height = 0;
  const idat = [];
  for (let i = 8; i < buf.length;) {
    const len = buf.readUInt32BE(i);
    const type = buf.subarray(i + 4, i + 8).toString('ascii');
    const data = buf.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); }
    if (type === 'IDAT') idat.push(data);
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = 1 + width * 4;
  const recon = Buffer.alloc(height * width * 4);
  for (let row = 0; row < height; row++) {
    const filter = raw[row * stride];
    for (let col = 0; col < width * 4; col++) {
      const a = col >= 4 ? recon[row * width * 4 + col - 4] : 0;
      const b = row > 0 ? recon[(row - 1) * width * 4 + col] : 0;
      const c = row > 0 && col >= 4 ? recon[(row - 1) * width * 4 + col - 4] : 0;
      const cur = raw[row * stride + 1 + col];
      let v = cur;
      if (filter === 1) v = (cur + a) & 0xff;
      else if (filter === 2) v = (cur + b) & 0xff;
      else if (filter === 3) v = (cur + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (cur + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      recon[row * width * 4 + col] = v;
    }
  }
  const off = (y * width + x) * 4;
  return [recon[off], recon[off + 1], recon[off + 2], recon[off + 3]];
}

function fixture() {
  const m = nativeFabricUIManager;
  const ios = __petasosConfig.platform === 'ios';
  const MODAL = ios ? 'RCTModalHostView' : 'ModalHostView';
  const VIEW = ios ? 'RCTView' : 'View';
  globalThis.RN$stopSurface = () => {};
  const events = (__petasos.expo = {events: [], taps: [], hardwareBack: 0});
  globalThis.__rctDeviceEventEmitter = {
    emit(name) { if (name === 'hardwareBackPress') events.hardwareBack++; },
  };
  globalThis.RN$AppRegistry = {
    getAppKeys: () => ['main'],
    runApplication(_, {rootTag}) {
      let nextTag = 0;
      const makeNode = (type, props, children = []) => {
        const tag = (nextTag += 2);
        const f = {type, tag: 5, stateNode: {canonical: {currentProps: props, nativeTag: tag}}};
        const style = props.style ?? {};
        f.stateNode.node = m.createNode(tag, type, rootTag, {collapsable: false, ...style}, f);
        if (children.length) {
          const set = m.createChildSet(rootTag);
          for (let i = 0; i < children.length; i++) {
            children[i].return = f;
            if (i + 1 < children.length) children[i].sibling = children[i + 1];
            m.appendChildToSet(set, children[i].stateNode.node);
          }
          f.child = children[0];
          f.stateNode.node = m.cloneNodeWithNewChildren(f.stateNode.node, set);
        }
        return f;
      };

      let modal1Props = {visible: true, presentationStyle: 'fullScreen', style: {position: 'absolute'}};
      let modal2 = null;
      let mountModal1 = true;

      const buildTree = () => {
        const behind = makeNode(VIEW, {
          testID: 'behind', accessible: true, accessibilityLabel: 'Behind',
          style: {position: 'absolute', left: 0, top: 0, width: 200, height: 60, backgroundColor: 0xff2563eb},
        });
        const containerChildren = [behind];

        if (mountModal1) {
          const modalBtn = makeNode(VIEW, {
            testID: 'modal-btn', accessible: true, accessibilityLabel: 'In the modal',
            style: {position: 'absolute', left: 40, top: 300, width: 200, height: 50, backgroundColor: 0xff16a34a},
          });
          const modalContent = makeNode(VIEW, {
            style: {flex: 1, backgroundColor: 0xffff8800},
          }, [modalBtn]);
          const modal1 = makeNode(MODAL, modal1Props, [modalContent]);
          containerChildren.push(modal1);
        }

        if (modal2) {
          const topBtn = makeNode(VIEW, {
            testID: 'modal2-btn', accessible: true, accessibilityLabel: 'Top modal',
            style: {position: 'absolute', left: 40, top: 200, width: 200, height: 50, backgroundColor: 0xff9333ea},
          });
          const topContent = makeNode(VIEW, {
            style: {flex: 1, backgroundColor: 0xfffef08a},
          }, [topBtn]);
          const m2 = makeNode(MODAL, modal2, [topContent]);
          containerChildren.push(m2);
        }

        // Offset & clipped parent to verify Modal escapes parent origin and overflow clipping.
        const parent = makeNode(VIEW, {
          style: {marginTop: 80, marginLeft: 20, width: 260, height: 100, overflow: 'hidden', backgroundColor: 0xffffffff},
        }, containerChildren);

        const rootSet = m.createChildSet(rootTag);
        m.appendChildToSet(rootSet, parent.stateNode.node);
        m.completeRoot(rootTag, rootSet);
        __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: rootTag, current: {child: parent}});
        return parent;
      };

      const findByTag = (f, tag) => {
        if (!f) return null;
        if (f.stateNode?.canonical?.nativeTag === tag) return f;
        return findByTag(f.child, tag) || findByTag(f.sibling, tag);
      };

      let currentParent = buildTree();
      m.registerEventHandler((f, type) => {
        if (type === 'topShow' || type === 'topDismiss' || type === 'topRequestClose') {
          events.events.push(`${type}:${f.stateNode.canonical.currentProps.presentationStyle ?? ''}`);
        } else if (type === 'topTouchEnd') {
          const tid = f.stateNode?.canonical?.currentProps?.testID;
          if (tid) events.taps.push(tid);
        }
      });

      // Expose deterministic state transitions for the test script.
      globalThis.__modalTest = {
        setModal1Visible(visible) {
          // Mutate the existing ModalHostView node in place, matching React updating visible={false}.
          const findModal = n => (!n ? null : n.type === MODAL ? n : findModal(n.child) || findModal(n.sibling));
          const mf = findModal(currentParent);
          mf.stateNode.canonical.currentProps = {...mf.stateNode.canonical.currentProps, visible};
          __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: rootTag, current: {child: currentParent}});
        },
        setModal1PresentationStyle(presentationStyle) {
          const findModal = n => (!n ? null : n.type === MODAL ? n : findModal(n.child) || findModal(n.sibling));
          const mf = findModal(currentParent);
          mf.stateNode.canonical.currentProps = {...mf.stateNode.canonical.currentProps, presentationStyle};
          __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: rootTag, current: {child: currentParent}});
        },
        openSecondModal() {
          modal2 = {visible: true, presentationStyle: 'pageSheet', style: {position: 'absolute'}};
          currentParent = buildTree();
        },
        closeSecondModal() {
          modal2 = null;
          currentParent = buildTree();
        },
        unmountModal1() {
          mountModal1 = false;
          currentParent = buildTree();
        },
      };
      void findByTag;
    },
  };
}

function walkTexts(node, out = []) {
  if (!node) return out;
  if (node.name) out.push(node.name);
  if (node.text) out.push(node.text);
  for (const c of node.children ?? []) walkTexts(c, out);
  return out;
}

function findNode(node, pred) {
  if (!node) return null;
  if (pred(node)) return node;
  for (const c of node.children ?? []) {
    const f = findNode(c, pred);
    if (f) return f;
  }
  return null;
}

async function runPlatform(platform) {
  const dir = mkdtempSync(join(tmpdir(), `petasos-modal-${platform}-`));
  try {
    const js = join(dir, 'app.js');
    const hbc = join(dir, 'app.hbc');
    writeFileSync(js, `(${fixture})();\n`);
    execFileSync(process.execPath, ['src/pack.mjs', platform, js, hbc], {stdio: 'inherit'});

    const rnDir = requireHost('.');
    const tester = testerIn(rnDir);
    const hostTag = execFileSync('bash', ['scripts/host-name.sh'], {encoding: 'utf8'}).trim();
    const prebuiltPath = join(rnDir, 'prebuilt.json');
    const hasScreenRaise = !existsSync(prebuiltPath)
      || JSON.parse(readFileSync(prebuiltPath, 'utf8')).name?.startsWith(hostTag + '-');
    const child = spawn(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({input: child.stdout});
    const waitReply = () => new Promise((resolve, reject) => {
      const onExit = code => { rl.off('line', onLine); reject(new Error(`host exited ${code}`)); };
      const onLine = line => {
        if (!line.startsWith('{')) return;
        const msg = JSON.parse(line);
        if (msg.type === 'lc') { rl.off('line', onLine); child.off('exit', onExit); resolve(msg); }
      };
      rl.on('line', onLine);
      child.once('exit', onExit);
    });
    const sendRaw = expr => {
      const p = waitReply();
      child.stdin.write(Buffer.byteLength(expr) + '\n' + expr);
      return p;
    };
    const cmd = (name, arg) => sendRaw(`$$petasos(${JSON.stringify(name)},${JSON.stringify(arg)})`);

    try {
      // 1. Launch: ModalHostView mounts with visible=true inside offset+clipped parent
      const launched = await cmd('launch', {});
      assert.equal(launched.ok, true, JSON.stringify(launched));

      const rep1 = await cmd('report', {});
      assert.deepEqual(rep1.value.unsupported, [], `${platform}: ModalHostView should not be unsupported`);
      assert.deepEqual(rep1.value.expo.events, ['topShow:fullScreen'], `${platform}: onShow should fire once`);

      // 2. Tree isolation & full-screen geometry (escaping offset & overflow:hidden parent)
      const obs1 = await cmd('observe', {});
      const labels1 = walkTexts(obs1.value.root);
      assert.ok(labels1.includes('In the modal'), `${platform}: modal content should be visible: ${labels1}`);
      assert.ok(!labels1.includes('Behind'), `${platform}: app behind modal must be hidden from tests: ${labels1}`);
      const modalBtn = findNode(obs1.value.root, n => n.testId === 'modal-btn');
      assert.ok(modalBtn, `${platform}: modal-btn should be found`);
      assert.ok(Math.abs(modalBtn.rect.x - 40) < 1, `${platform}: modal-btn x should be screen-relative (~40), got ${modalBtn.rect.x}`);
      assert.ok(Math.abs(modalBtn.rect.y - 300) < 1, `${platform}: modal-btn y should be screen-relative (~300), got ${modalBtn.rect.y}`);
      assert.equal(modalBtn.states.hidden, false, `${platform}: modal-btn should not be clipped by parent`);

      // 3. Screenshot renders modal above app & outside clipped parent (orange #ff8800)
      const shot = join(dir, 'modal.png');
      assert.equal((await cmd('screenshot', shot)).ok, true);
      const [px, py] = hasScreenRaise ? [10, 10] : [300, 960];
      const sample = pngPixel(shot, px, py);
      assert.ok(sample[0] > 230 && sample[1] > 110 && sample[1] < 160 && sample[2] < 30,
        `${platform}: expected orange modal background at (${px},${py}), got rgba(${sample})`);

      // 4. Hit testing: tapping modal button hits it; tapping behind-button coords does NOT hit 'behind'
      assert.equal((await cmd('tapAt', {x: 100, y: 325})).ok, true);
      assert.equal((await cmd('tapAt', {x: 60, y: 100})).ok, true);
      const rep2 = await cmd('report', {});
      assert.deepEqual(rep2.value.expo.taps, ['modal-btn'], `${platform}: only modal-btn should receive tap`);

      // 5. back() behavior while fullScreen modal is open
      const back1 = await cmd('back', {});
      if (platform === 'android') {
        assert.equal(back1.ok, true, `${platform}: back() should dispatch onRequestClose`);
        const repBack = await cmd('report', {});
        assert.ok(repBack.value.expo.events.includes('topRequestClose:fullScreen'), `${platform}: expected topRequestClose`);
        assert.equal(repBack.value.expo.hardwareBack, 0, `${platform}: hardwareBackPress must not leak behind modal`);
      } else {
        assert.equal(back1.ok, false, `${platform}: fullScreen iOS modal should reject back()`);
        assert.equal(back1.code, 'NOT_ACTIONABLE');
      }

      // 6. Stacked second modal (pageSheet): hides first modal, iOS back() fires onRequestClose, unmount restores first
      await sendRaw(`__modalTest.openSecondModal(); $$petasos("advance", {ms: 16})`);
      const obs2 = await cmd('observe', {});
      const labels2 = walkTexts(obs2.value.root);
      assert.ok(labels2.includes('Top modal'), `${platform}: stacked modal should be visible: ${labels2}`);
      assert.ok(!labels2.includes('In the modal'), `${platform}: lower modal should be hidden behind top modal: ${labels2}`);
      const back2 = await cmd('back', {});
      assert.equal(back2.ok, true, `${platform}: pageSheet back() should dispatch onRequestClose`);
      const repStack = await cmd('report', {});
      assert.ok(repStack.value.expo.events.includes('topRequestClose:pageSheet'), `${platform}: expected pageSheet topRequestClose`);

      await sendRaw(`__modalTest.closeSecondModal(); $$petasos("advance", {ms: 16})`);
      const obs3 = await cmd('observe', {});
      assert.ok(walkTexts(obs3.value.root).includes('In the modal'), `${platform}: closing top modal restores lower modal`);

      // 7. visible={false} fires onDismiss once and reveals app behind
      await sendRaw(`__modalTest.setModal1Visible(false); $$petasos("advance", {ms: 16})`);
      const obs4 = await cmd('observe', {});
      const labels4 = walkTexts(obs4.value.root);
      assert.ok(labels4.includes('Behind'), `${platform}: app behind should reappear after visible=false: ${labels4}`);
      assert.ok(!labels4.includes('In the modal'), `${platform}: dismissed modal content should be hidden: ${labels4}`);
      const repDismiss = await cmd('report', {});
      assert.equal(repDismiss.value.expo.events.filter(e => e.startsWith('topDismiss:')).length, 1,
        `${platform}: onDismiss should fire once`);

      // 8. Re-opening & direct unmount restores app behind cleanly
      await sendRaw(`__modalTest.setModal1Visible(true); $$petasos("advance", {ms: 16})`);
      const obs5 = await cmd('observe', {});
      assert.ok(walkTexts(obs5.value.root).includes('In the modal'), `${platform}: re-opened modal visible`);
      await sendRaw(`__modalTest.unmountModal1(); $$petasos("advance", {ms: 16})`);
      const obs6 = await cmd('observe', {});
      assert.ok(walkTexts(obs6.value.root).includes('Behind'), `${platform}: direct unmount restores app behind`);
    } finally {
      child.kill();
    }
    console.log(`ok    modal (${platform})`);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

await runPlatform('ios');
await runPlatform('android');

// --- Regression tests for isolation & stacking edge cases (Codex review findings) ---
function edgeFixture() {
  const m = nativeFabricUIManager;
  const ios = __petasosConfig.platform === 'ios';
  const MODAL = ios ? 'RCTModalHostView' : 'ModalHostView';
  const VIEW = ios ? 'RCTView' : 'View';
  const SCROLL = ios ? 'RCTScrollView' : 'RCTScrollView';
  const SCROLL_CONTENT = ios ? 'RCTScrollContentView' : 'RCTScrollContentView';
  const INPUT = ios ? 'RCTSinglelineTextInputView' : 'AndroidTextInput';
  globalThis.RN$stopSurface = () => {};
  const state = (__petasos.expo = {
    taps: [], headerTapped: 0, outsideTapped: 0, scrollEvents: 0, textChanges: [], shows: [],
  });
  globalThis.RN$AppRegistry = {
    getAppKeys: () => ['main'],
    runApplication(_, {rootTag}) {
      let nextTag = 0;
      const makeNode = (type, props, children = []) => {
        const tag = (nextTag += 2);
        const f = {type, tag: 5, stateNode: {canonical: {currentProps: props, nativeTag: tag}}};
        const style = props.style ?? {};
        f.stateNode.node = m.createNode(tag, type, rootTag, {collapsable: false, ...style}, f);
        if (children.length) {
          const set = m.createChildSet(rootTag);
          for (let i = 0; i < children.length; i++) {
            children[i].return = f;
            if (i + 1 < children.length) children[i].sibling = children[i + 1];
            m.appendChildToSet(set, children[i].stateNode.node);
          }
          f.child = children[0];
          f.stateNode.node = m.cloneNodeWithNewChildren(f.stateNode.node, set);
        }
        return f;
      };

      // Persistent modal fibers so visibility transitions preserve instances (like React).
      const modalABtn = makeNode(VIEW, {
        testID: 'modal-a-btn', accessible: true, accessibilityLabel: 'Modal A',
        style: {position: 'absolute', left: 20, top: 60, width: 160, height: 50, backgroundColor: 0xff22c55e},
      });
      const modalAContent = makeNode(VIEW, {style: {flex: 1, backgroundColor: 0xffff8800}}, [modalABtn]);
      const modalA = makeNode(MODAL, {visible: false, testID: 'modal-a', style: {position: 'absolute'}}, [modalAContent]);

      const modalBBtn = makeNode(VIEW, {
        testID: 'modal-b-btn', accessible: true, accessibilityLabel: 'Modal B',
        style: {position: 'absolute', left: 20, top: 60, width: 160, height: 50, backgroundColor: 0xff3b82f6},
      });
      const modalBContent = makeNode(VIEW, {style: {flex: 1, backgroundColor: 0xfffef08a}}, [modalBBtn]);
      const modalB = makeNode(MODAL, {visible: false, testID: 'modal-b', style: {position: 'absolute'}}, [modalBContent]);

      const hiddenModalContent = makeNode(VIEW, {style: {flex: 1, backgroundColor: 0xffef4444}}, [
        makeNode(VIEW, {testID: 'hidden-modal-btn', accessible: true, accessibilityLabel: 'Hidden modal', style: {width: 100, height: 40}}),
      ]);
      const hiddenModal = makeNode(MODAL, {visible: true, testID: 'hidden-modal', style: {position: 'absolute'}}, [hiddenModalContent]);
      const hiddenBranch = makeNode(VIEW, {style: {display: 'none'}}, [hiddenModal]);

      const bgInput = makeNode(INPUT, {
        testID: 'bg-input', accessible: true, text: '', style: {width: 200, height: 40, zIndex: 1},
      });
      const bgFiller = makeNode(VIEW, {
        testID: 'bg-visible', accessible: true, accessibilityLabel: 'Bg visible',
        style: {width: 200, height: 1800, backgroundColor: 0xffffffff},
      });
      const scrollContent = makeNode(SCROLL_CONTENT, {style: {width: 390, height: 2000}}, [
        bgInput, bgFiller, modalA, modalB, hiddenBranch,
      ]);
      const scroller = makeNode(SCROLL, {style: {width: 390, height: 600}}, [scrollContent]);

      const rs = m.createChildSet(rootTag);
      m.appendChildToSet(rs, scroller.stateNode.node);
      m.completeRoot(rootTag, rs);
      const commit = () => __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: rootTag, current: {child: scroller}});
      commit();

      // Simulate a covered navigation header button and a covered screens outside-tap handler.
      let coveredSheetOpen = true;
      __petasos.registerPresentation({
        id: 'test.covered-sheet',
        layer: 'screen',
        current: () => null,
        outside({root}) {
          if (!coveredSheetOpen) return false;
          if (root && !__petasos.view.within(scroller, root)) return false;
          state.outsideTapped++;
          return true;
        },
      });
      __petasos.views[SCROLL] = () => {
        __petasos.headerItems.set('bg-back', {
          screen: scroller,
          node: {rect: {x: 0, y: 40, width: 200, height: 100}, states: {}},
          press: () => { state.headerTapped++; },
        });
        return false;
      };

      let openModalOnFocus = false;
      m.registerEventHandler((f, type, payload) => {
        if (type === 'topShow') state.shows.push(f.stateNode.canonical.currentProps.testID);
        else if (type === 'topTouchEnd') {
          const tid = f.stateNode?.canonical?.currentProps?.testID;
          if (tid) state.taps.push(tid);
        } else if (type === 'topScroll') state.scrollEvents++;
        else if (type === 'topFocus' && openModalOnFocus) {
          openModalOnFocus = false;
          modalA.stateNode.canonical.currentProps = {...modalA.stateNode.canonical.currentProps, visible: true};
          commit();
        } else if (type === 'topChange') state.textChanges.push(payload.text);
      });

      globalThis.__edgeTest = {
        setCoveredSheetOpen(v) { coveredSheetOpen = v; },
        setOpenModalOnFocus(v) { openModalOnFocus = v; },
        setVisible(which, visible) {
          const target = which === 'a' ? modalA : modalB;
          target.stateNode.canonical.currentProps = {...target.stateNode.canonical.currentProps, visible};
          commit();
        },
        orders() {
          const draw = __petasos.draws[MODAL];
          return {a: draw(modalA)?.[0]?.order ?? null, b: draw(modalB)?.[0]?.order ?? null};
        },
      };
    },
  };
}

async function runEdgeCases(platform) {
  const dir = mkdtempSync(join(tmpdir(), `petasos-modal-edge-${platform}-`));
  try {
    const js = join(dir, 'app.js');
    const hbc = join(dir, 'app.hbc');
    writeFileSync(js, `(${edgeFixture})();\n`);
    execFileSync(process.execPath, ['src/pack.mjs', platform, js, hbc], {stdio: 'inherit'});

    const rnDir = requireHost('.');
    const tester = testerIn(rnDir);
    const hostTag = execFileSync('bash', ['scripts/host-name.sh'], {encoding: 'utf8'}).trim();
    const prebuiltPath = join(rnDir, 'prebuilt.json');
    const hasOrderRaise = !existsSync(prebuiltPath)
      || JSON.parse(readFileSync(prebuiltPath, 'utf8')).name?.startsWith(hostTag + '-');
    const child = spawn(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({input: child.stdout});
    const waitReply = () => new Promise((resolve, reject) => {
      const onExit = code => { rl.off('line', onLine); reject(new Error(`host exited ${code}`)); };
      const onLine = line => {
        if (!line.startsWith('{')) return;
        const msg = JSON.parse(line);
        if (msg.type === 'lc') { rl.off('line', onLine); child.off('exit', onExit); resolve(msg); }
      };
      rl.on('line', onLine);
      child.once('exit', onExit);
    });
    const sendRaw = expr => {
      const p = waitReply();
      child.stdin.write(Buffer.byteLength(expr) + '\n' + expr);
      return p;
    };
    const cmd = (name, arg) => sendRaw(`$$petasos(${JSON.stringify(name)},${JSON.stringify(arg)})`);

    try {
      assert.equal((await cmd('launch', {})).ok, true);

      // 1. Modal inside display:'none' ancestor must NOT activate, fire onShow, or hide background.
      const obs0 = await cmd('observe', {});
      const labels0 = walkTexts(obs0.value.root);
      assert.ok(labels0.includes('Bg visible'), `${platform}: display:none modal must not hide app: ${labels0}`);
      assert.ok(!labels0.includes('Hidden modal'), `${platform}: display:none modal must not be visible`);
      const rep0 = await cmd('report', {});
      assert.deepEqual(rep0.value.expo.shows, [], `${platform}: display:none modal must not fire onShow`);

      // 2. Focus background input, then open Modal B followed by Modal A (A is earlier in tree, later in presentation).
      const bgInput = findNode(obs0.value.root, n => n.testId === 'bg-input');
      assert.ok(bgInput, `${platform}: bg-input should exist`);
      assert.equal((await cmd('perform', {id: bgInput.id, kind: 'focus'})).ok, true);

      await sendRaw(`__edgeTest.setVisible("b", true); $$petasos("advance", {ms: 16})`);
      await sendRaw(`__edgeTest.setVisible("a", true); $$petasos("advance", {ms: 16})`);

      // 3. Typing, fill(), clear, and scrollIntoView on covered background targets must fail closed with NOT_ACTIONABLE.
      const typed = await cmd('type', {text: 'x'});
      assert.equal(typed.ok, false, `${platform}: typing behind modal must fail`);
      assert.equal(typed.code, 'NOT_ACTIONABLE');
      const filled = await cmd('fill', {id: bgInput.id, text: 'secret'});
      assert.equal(filled.ok, false, `${platform}: fill() on covered focused input must fail`);
      assert.equal(filled.code, 'NOT_ACTIONABLE');
      const cleared = await cmd('perform', {id: bgInput.id, kind: 'clear'});
      assert.equal(cleared.ok, false, `${platform}: clear on covered focused input must fail`);
      assert.equal(cleared.code, 'NOT_ACTIONABLE');
      const bgVisible = findNode(obs0.value.root, n => n.testId === 'bg-visible');
      assert.ok(bgVisible, `${platform}: bg-visible should exist`);
      const scrolled = await cmd('perform', {id: bgVisible.id, kind: 'scrollIntoView'});
      assert.equal(scrolled.ok, false, `${platform}: scrollIntoView on covered background node must fail`);
      assert.equal(scrolled.code, 'NOT_ACTIONABLE');

      // 4. Tapping Modal A button (overlapping bg header + bg screens outside + inside bg ScrollView):
      //    must hit modal-a-btn, must NOT trigger header or outside handler, must NOT scroll background ScrollView.
      const obsA = await cmd('observe', {});
      const btnA = findNode(obsA.value.root, n => n.testId === 'modal-a-btn');
      assert.ok(btnA, `${platform}: Modal A (opened after B) must be on top`);
      assert.equal((await cmd('perform', {id: btnA.id, kind: 'tap'})).ok, true);

      // 5. Swiping inside Modal A must NOT scroll the enclosing background ScrollView.
      assert.equal((await cmd('swipe', {from: {x: 150, y: 400}, to: {x: 150, y: 120}, ms: 200, momentum: false})).ok, true);

      const rep1 = await cmd('report', {});
      assert.deepEqual(rep1.value.expo.taps, ['modal-a-btn'], `${platform}: tap must reach modal-a-btn`);
      assert.equal(rep1.value.expo.headerTapped, 0, `${platform}: covered header button must not fire`);
      assert.equal(rep1.value.expo.outsideTapped, 0, `${platform}: covered outside handler must not fire`);
      assert.equal(rep1.value.expo.scrollEvents, 0, `${platform}: background ScrollView must not scroll`);
      assert.deepEqual(rep1.value.expo.textChanges, [], `${platform}: covered TextInput must not receive text`);

      // 6. Presentation order: Modal A was opened after Modal B, so A's draw order > B's.
      const orderReply = await sendRaw(`__petasos.expo.orders = __edgeTest.orders(); $$petasos("report", {})`);
      assert.ok(orderReply.value.expo.orders.a > orderReply.value.expo.orders.b,
        `${platform}: expected Modal A draw order > Modal B, got ${JSON.stringify(orderReply.value.expo.orders)}`);
      if (hasOrderRaise) {
        const shot = join(dir, 'order.png');
        assert.equal((await cmd('screenshot', shot)).ok, true);
        const px = pngPixel(shot, 10, 10);
        // Modal A is orange (#ff8800), Modal B is yellow (#fef08a).
        assert.ok(px[0] > 230 && px[1] > 110 && px[1] < 160 && px[2] < 30,
          `${platform}: expected Modal A orange on top at (10,10), got rgba(${px})`);
      }

      // 7. If onFocus opens a modal during fill(), fill() must NOT edit the newly covered input.
      await sendRaw(`__edgeTest.setCoveredSheetOpen(false); __edgeTest.setVisible("a", false); __edgeTest.setVisible("b", false); $$petasos("advance", {ms: 16})`);
      assert.equal((await cmd('dismissKeyboard', {})).ok, true);
      const showsBefore = (await cmd('report', {})).value.expo.shows.length;
      await sendRaw(`__edgeTest.setOpenModalOnFocus(true); $$petasos("advance", {ms: 16})`);
      const fillOnFocus = await cmd('fill', {id: bgInput.id, text: 'blocked'});
      assert.equal(fillOnFocus.ok, false, `${platform}: fill() must fail if onFocus opens a modal`);
      assert.equal(fillOnFocus.code, 'NOT_ACTIONABLE');
      const repFinal = await cmd('report', {});
      assert.equal(repFinal.value.expo.shows.length, showsBefore + 1, `${platform}: onFocus must have actually fired and opened Modal A`);
      assert.deepEqual(repFinal.value.expo.textChanges, [], `${platform}: input covered by onFocus modal must not receive text`);
    } finally {
      child.kill();
    }
    console.log(`ok    modal-edge (${platform})`);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

await runEdgeCases('ios');
await runEdgeCases('android');
