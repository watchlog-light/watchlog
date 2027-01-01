// SPDX-License-Identifier: AGPL-3.0-only
// The checks of the Security page and everything it says about them (SPEC §4.20): one place for
// the dashboard, the backend's messages, MCP and the docs. Plain JavaScript with no dependencies,
// so the backend's image runs it as it is and the web bundles it.
export * from './catalog.js';
export { circleFacts } from './facts.js';
export * from './names.js';
export * from './quiet.js';
export * from './render.js';
export * from './rows.js';
export { isLogin, isOutside, isProgram, linkedWith, ORDERS, placeKey, whenOf } from './links.js';
export { lockOut, stepsOf, strangerSteps } from './steps.js';
export { CIRCLES, pastTitle, storyOf } from './story.js';
export { SECURITY_WORDS } from './words.js';
