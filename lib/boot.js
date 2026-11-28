// Package entry. Kept deliberately dumb: the host loader imports this file, and
// everything interesting lives in main.js so it can be unit-tested directly.
export { name, Config, apply, resolveSettings } from './main.js'
