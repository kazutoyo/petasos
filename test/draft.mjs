// The drafts name what the linked native source has on each platform, and only that.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

const app = mkdtempSync(join(tmpdir(), 'draft-'));
const write = (file, text) => { const path = join(app, file); mkdirSync(dirname(path), {recursive: true}); writeFileSync(path, text); return path; };
const draft = (...names) => spawnSync('node', ['src/draft.mjs', app, ...names], {encoding: 'utf8'});
try {
  write('package.json', '{"dependencies": {"expo": "*"}}');
  write('shop/ios/ShopModule.swift', `public class ShopModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Shop")
    Constant("version") { "1" }
    AsyncFunction("buy") { (id: String) in }
    Function("receiptIOS") { "" }
    Class(Item.self) {
      Property("price") { 1 }
    }
    View(ShopView.self) {
      Prop("color") { }
      AsyncFunction("focus") { }
    }
    Function("last") { }
  }
}`);
  write('shop/android/ShopModule.kt', `class ShopModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Shop")
    AsyncFunction<String>("buy") { id: String -> }
    Function("last") { }
  }
}
class NotLinkedModule : Module() { }`);
  write('update/android/UpdateModule.kt', 'class UpdateModule : Module() {\n  override fun definition() = ModuleDefinition {\n    Name("Update")\n    AsyncFunction("check") { }\n  }\n}');
  write('sign/ios/RNSign.mm', '@implementation RNSign\nRCT_EXPORT_MODULE()\nRCT_EXPORT_METHOD(\n    signIn:(NSString *)id)\n{}\nRCT_EXPORT_SYNCHRONOUS_TYPED_METHOD(NSString *, user)\n{}\n- (void)helper {}\n@end');
  write('sign/android/SignModule.java', 'class SignModule extends NativeSignSpec {\n  @Override\n  public String getName() {\n    return SignImpl.NAME;\n  }\n  @Override\n  public void signIn(String id) {}\n  private void helper() {}\n}');
  write('sign/android/SignImpl.java', 'class SignImpl {\n  static final String TAG = "Other";\n  static final String NAME = "RNSign";\n}');
  const at = p => join(app, p);
  const answers = {
    'resolve ios': {modules: [{pods: [{podspecDir: at('shop/ios')}], modules: [{name: null, class: 'ShopModule'}]}]},
    'resolve android': {modules: [{projects: [{sourceDir: at('shop/android'), modules: [{classifier: 'a.ShopModule', name: null}]}, {sourceDir: at('update/android'), modules: [{classifier: 'a.UpdateModule'}]}]}]},
    'react-native-config ios': {dependencies: {sign: {platforms: {ios: {podspecPath: at('sign/ios/RNSign.podspec')}}}}},
    'react-native-config android': {dependencies: {sign: {platforms: {android: {sourceDir: at('sign/android')}}}}},
  };
  chmodSync(write('node_modules/.bin/expo-modules-autolinking', `#!/usr/bin/env node\nconst [command, , platform] = process.argv.slice(2);\nconsole.log('a warning first');\nconsole.log(JSON.stringify(${JSON.stringify(answers)}[command + ' ' + platform]));`), 0o755);

  const list = draft();
  assert.equal(list.stdout, 'RNSign  iOS, Android\nShop  iOS, Android\nUpdate  Android\n', list.stderr);

  const {stdout, status} = draft('Shop', 'Update', 'RNSign');
  assert.equal(status, 0);
  const names = module => [...stdout.split(`// ${module}\n`)[1].split('});')[0].matchAll(/\/\/ ([\w#]+): .*?(\(not on \w+\))?$/gm)].map(m => m[1] + (m[2] ? ' ' + m[2] : '')).filter(n => !/^(iOS|Android)$/.test(n));
  assert.deepEqual(names('Shop'), ['version (not on Android)', 'buy', 'receiptIOS (not on Android)', 'Item (not on Android)', 'Item#price (not on Android)', 'last']);
  assert.deepEqual(names('RNSign'), ['signIn', 'user (not on Android)']);
  assert.match(stdout, /buy: ShopModule\.swift:5, ShopModule\.kt:4/);

  // The draft is a stand-in file already: a module that a platform lacks is absent there.
  for (const platform of ['ios', 'android']) {
    const absent = new Set, made = [], add = name => made.push(name);
    new Function('__petasos', '__petasosConfig', stdout)({absent, expoModule: add, ignore: add}, {platform});
    assert.deepEqual([[...absent], made], platform === 'ios' ? [['Update'], ['Shop', 'RNSign']] : [[], ['Shop', 'Update', 'RNSign']]);
  }
  const unknown = draft('Nope');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stdout, /Nope: no native source/);
  console.log('PASS');
} finally { rmSync(app, {recursive: true, force: true}); }
