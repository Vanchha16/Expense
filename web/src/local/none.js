// Stand-in for localApi.js in the normal (server) build, which never calls it.
const off = () => { throw new Error('Preview only'); };
export const localApi = off;
export const saveFile = off;
export const onStoreChange = () => {};
