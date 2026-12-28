// Preloaded into every unit test. The store sends requests by itself, and an app that happens to run on this computer
// would act on them: open its cameras, start live tracking. A test that needs answers puts its own fetch in place.
globalThis.fetch = async input => {
 throw new TypeError(`A unit test tried to reach ${input.url ?? input}`);
};
