// The steps of `petasos open` for src/run.mts: opens an app, runs any `--fill`/`--tap` actions in order, and prints what is on screen and which native modules it did not find.
// Between the steps the app gets the answers to its requests. It goes on where a test would fail because the app used native code that petasos has no mock for.
import {consumeOpenActionsFile} from './open-actions.mts';
import {networkOf, websocketOf} from './project.mts';

export const websocket = await websocketOf(process.env.PETASOS_PROJECT);
export const network = await networkOf(process.env.PETASOS_PROJECT);
const initialProps = process.env.PETASOS_INITIAL_PROPS ? JSON.parse(process.env.PETASOS_INITIAL_PROPS) : undefined;
const actions = consumeOpenActionsFile(process.env.PETASOS_OPEN_ACTIONS_FILE);
const actionSteps = actions.map(action =>
  action.kind === 'fill'
    ? ['openFill', {target: action.target, value: action.value}]
    : ['openTap', {target: action.target}],
);

export default [
  ['launch', {explore: true, url: process.env.PETASOS_LINK || null, ...(initialProps && {initialProps})}],
  ...Array(6).fill(['advance', {ms: 500}]),
  ...actionSteps,
  ...(actionSteps.length ? Array(6).fill(['advance', {ms: 500}]) : []),
  ['observe', undefined, {onFailure: true}],
  ['report'],
];
