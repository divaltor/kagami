import { compatGlobal } from "./common/core-env-functions";

let webcrypto: Crypto;
export async function getWebCrypto() {
  if (webcrypto) {
    return webcrypto;
  }
  if (compatGlobal.crypto) {
    webcrypto = compatGlobal.crypto;
    return webcrypto;
  } else {
    // This is for Node.js.
    // eslint-disable-next-line import/no-nodejs-modules
    const module = await import("crypto");
    webcrypto = module.webcrypto as unknown as Crypto;
    return webcrypto;
  }
}
