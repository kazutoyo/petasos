// The steps of `petasos open` for src/run.mjs: opens an app and prints what is on screen and which native modules it did not find.
// Between the steps the app gets the answers to its requests. It goes on where a test would fail because the app used native code that petasos has no mock for.
import {networkOf} from './project.mjs';
export const network = await networkOf(process.env.PETASOS_PROJECT);
const initialProps = process.env.PETASOS_INITIAL_PROPS ? JSON.parse(process.env.PETASOS_INITIAL_PROPS) : undefined;
export default [['launch', {explore: true, url: process.env.PETASOS_LINK || null, ...(initialProps && {initialProps})}], ...Array(6).fill(['advance', {ms: 500}]), ['observe'], ['report']];
