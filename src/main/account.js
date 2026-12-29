import { randomBytes, randomInt, scrypt } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { open, replaceFile, seal } from "./crypto.js";

const derive = promisify(scrypt);
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 };
// No 0, O, 1 or I, which are easy to mix up on paper.
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const FREE_TRIES = 5, WAIT = 30_000;

const plainCode = text => String(text).toUpperCase().replace(/[^A-Z0-9]/g, "");
const makeCode = () => Array.from({ length: 6 }, () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join("")).join("-");

function checkPassword(password) {
  if (typeof password !== "string" || password.length < 12) throw new Error("Use at least 12 characters");
  if (password.length > 1000) throw new Error("That password is too long");
  if (new Set(password).size < 5) throw new Error("That password is too easy to guess");
}

async function wrap(purpose, secret, key) {
  const salt = randomBytes(16);
  return { salt: salt.toString("base64"), sealed: seal(await derive(secret.normalize("NFKC"), salt, 32, COST), purpose, key).toString("base64") };
}

async function unwrap(purpose, secret, { salt, sealed }) {
  const secretKey = await derive(secret.normalize("NFKC"), Buffer.from(salt, "base64"), 32, COST);
  try {
    return open(secretKey, purpose, Buffer.from(sealed, "base64"));
  } catch {
    return null;
  }
}

/**
 * One account, on this computer only. A random key encrypts what the app saves. That key is stored
 * twice, locked once by the password and once by the recovery code. Neither of those is stored.
 */
export class Account {
  #saved = null;
  #failures = 0;
  #waitUntil = 0;
  #queue = Promise.resolve();

  constructor(folder, { now = Date.now } = {}) {
    mkdirSync(folder, { recursive: true });
    this.path = join(folder, "account.json");
    this.now = now;
    try {
      const saved = JSON.parse(readFileSync(this.path, "utf8"));
      if (![saved.name, saved.password?.sealed, saved.password?.salt, saved.recovery?.sealed, saved.recovery?.salt].every(value => typeof value === "string")) throw new Error();
      this.#saved = saved;
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error(`The account file is damaged: ${this.path}`);
    }
  }

  get name() {
    return this.#saved?.name ?? null;
  }

  #save(changes) {
    const next = { ...this.#saved, ...changes };
    replaceFile(this.path, JSON.stringify(next));
    this.#saved = next;
  }

  // One at a time, so that many tries at once cannot get around the wait.
  #inTurn(work) {
    const result = this.#queue.then(work);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #try(purpose, secret) {
    if (!this.#saved) throw new Error("There is no account yet");
    const left = Math.ceil((this.#waitUntil - this.now()) / 1000);
    if (left > 0) throw new Error(`Too many wrong tries. Wait ${left} seconds`);
    const key = String(secret).length <= 1000 ? await unwrap(purpose, String(secret), this.#saved[purpose]) : null;
    if (key) {
      this.#failures = 0;
      return key;
    }
    if (++this.#failures >= FREE_TRIES) this.#waitUntil = this.now() + WAIT;
    throw new Error(purpose === "password" ? "That password is not right" : "That recovery code is not right");
  }

  register(name, password) {
    return this.#inTurn(async () => {
      if (this.#saved) throw new Error("There is already an account on this computer");
      const shown = String(name ?? "").trim().slice(0, 60);
      if (!shown) throw new Error("Enter your name");
      checkPassword(password);
      const key = randomBytes(32);
      const code = makeCode();
      this.#save({ version: 1, name: shown, password: await wrap("password", password, key), recovery: await wrap("recovery", plainCode(code), key) });
      return { key, code };
    });
  }

  signIn(password) {
    return this.#inTurn(() => this.#try("password", password));
  }

  recover(code, password) {
    return this.#inTurn(async () => {
      const key = await this.#try("recovery", plainCode(code));
      checkPassword(password);
      this.#save({ password: await wrap("password", password, key) });
      return key;
    });
  }

  changePassword(current, next) {
    return this.#inTurn(async () => {
      const key = await this.#try("password", current);
      checkPassword(next);
      this.#save({ password: await wrap("password", next, key) });
    });
  }

  newCode(password) {
    return this.#inTurn(async () => {
      const key = await this.#try("password", password);
      const code = makeCode();
      this.#save({ recovery: await wrap("recovery", plainCode(code), key) });
      return code;
    });
  }

  forget() {
    rmSync(this.path, { force: true });
    this.#saved = null;
  }
}
