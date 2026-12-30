import { createSignal, onMount, onCleanup, Show } from "solid-js";
import { ArrowRight, LockKeyhole, UserRoundCheck } from "lucide-solid";
import { call, errorMessage, type Identity } from "./api";
import "../account.css";
import { flushTextDrafts } from "./draft-queue";

export const readAccount = () => call("auth_status");

export function Account(props: {
  user: Identity | null;
  reason?: string;
  guestDraft?: string;
  onLogin: (user: Identity, requestedDraft?: string) => void;
  onLogout: () => Promise<void>;
  onChat: () => void;
  onOutline?: () => void;
}) {
  let form!: HTMLFormElement;
  const origin = document.activeElement;
  onMount(() => form.querySelector<HTMLElement>("h1")?.focus());
  onCleanup(() => {
    if (origin instanceof HTMLElement && origin.isConnected) origin.focus();
  });
  function keyboard(event: KeyboardEvent) {
    if (event.key !== "Tab" || !form.closest('[aria-modal="true"]')) return;
    const controls = Array.from(
      form.querySelectorAll<HTMLElement>(
        'button:enabled, input:enabled:not([type="hidden"]), a[href], [tabindex="0"]',
      ),
    );
    const first = controls[0],
      last = controls.at(-1);
    if (!first || !last) return;
    if (
      event.shiftKey &&
      (document.activeElement === first ||
        document.activeElement?.tagName === "H1")
    ) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  const [signup, setSignup] = createSignal(false);
  const [mode, setMode] = createSignal<
    "password" | "email" | "otp" | "browser" | "reset"
  >("password");
  const [email, setEmail] = createSignal("");
  const [info, setInfo] = createSignal("");
  const [clock, setClock] = createSignal(Date.now());
  const [retryAt, setRetryAt] = createSignal(0);
  const [otpDeadline, setOtpDeadline] = createSignal(0);
  const [mailCooldown, setMailCooldown] = createSignal({ email: "", until: 0 });
  const retrySeconds = () =>
    Math.max(0, Math.ceil((retryAt() - clock()) / 1000));
  const mailSeconds = () =>
    mailCooldown().email === email().trim().toLowerCase()
      ? Math.max(0, Math.ceil((mailCooldown().until - clock()) / 1000))
      : 0;
  onMount(() => {
    const timer = window.setInterval(() => {
      setClock(Date.now());
      if (
        !busy() &&
        mode() === "otp" &&
        otpDeadline() &&
        clock() >= otpDeadline()
      ) {
        setOtpDeadline(0);
        clearProof();
        setInfo("");
        setError(
          "This email code has expired. Choose Send another code to continue.",
        );
      }
    }, 1000);
    onCleanup(() => window.clearInterval(timer));
  });
  let browserAttempt: string | undefined;
  function cancelBrowser() {
    const attempt = browserAttempt;
    browserAttempt = undefined;
    if (attempt) void call("auth_browser_cancel", { attempt }).catch(() => {});
  }
  onCleanup(cancelBrowser);
  function change(next: ReturnType<typeof mode>) {
    if (next !== "browser") cancelBrowser();
    if (next !== "otp") setOtpDeadline(0);
    setSignup(false);
    setMode(next);
    setError("");
    setInfo("");
  }
  async function browser(method: "google" | "email") {
    if (busy() || retrySeconds()) return;
    setBusy(true);
    try {
      await flushTextDrafts();
      if (!form.isConnected) return;
      const pending = method === "google"
        ? await call("auth_browser_begin").catch(() => null)
        : null;
      browserAttempt = pending?.attempt;
      if (!form.isConnected) return cancelBrowser();
      const url = pending?.url ?? await call("auth_browser_url", { method });
      await call("open_external", { url });
      if (!form.isConnected) return cancelBrowser();
      change("browser");
      if (browserAttempt) void waitForBrowser(browserAttempt);
    } catch (e) {
      cancelBrowser();
      failed(e);
    } finally {
      setBusy(false);
    }
  }
  async function waitForBrowser(attempt: string) {
    try {
      const code = await call("auth_browser_wait", { attempt });
      if (browserAttempt !== attempt || mode() !== "browser" || !form.isConnected || busy()) return;
      if (!/^[\w-]{43}$/.test(code)) return;
      await submitForm(form, code);
    } catch {
      if (browserAttempt !== attempt || !form.isConnected || busy()) return;
      cancelBrowser();
      clearProof();
      change("password");
      setError("Browser sign-in ended. Choose Continue with Google to try again.");
    }
  }
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  function clearProof() {
    const field = form.querySelector<HTMLInputElement>('input[name="code"]');
    if (field) field.value = "";
  }
  function failed(err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? err.code
        : null;
    if (
      code === "EMAIL_VERIFICATION_REQUIRED" ||
      code === "VERIFICATION_DELIVERY_UNAVAILABLE"
    ) {
      change("password");
      if (code === "VERIFICATION_DELIVERY_UNAVAILABLE")
        setError(errorMessage(err));
      else setInfo(errorMessage(err));
      return;
    }
    if (code === "AUTH_RATE_LIMITED") {
      setClock(Date.now());
      setRetryAt(Date.now() + 60000);
    }
    if (
      code === "OTP_NO_LONGER_CURRENT" ||
      code === "OTP_DELIVERY_UNAVAILABLE"
    ) {
      clearProof();
      setOtpDeadline(0);
      change(code === "OTP_NO_LONGER_CURRENT" ? "otp" : "email");
    }
    if (code === "AUTH_CODE_INVALID_OR_EXPIRED") clearProof();
    setError(errorMessage(err));
  }
  async function requestCode(address: string) {
    const requestedAt = Date.now();
    await call("auth_email", { email: address, reset: false });
    if (!form.isConnected) return;
    setOtpDeadline(requestedAt + 300000);
    setClock(Date.now());
    setMailCooldown({
      email: address.toLowerCase(),
      until: Date.now() + 60000,
    });
    clearProof();
    change("otp");
    setInfo(
      "Enter the eight-digit code sent to " +
        address +
        ". Use the newest request. Codes expire after five minutes. Check Spam if the message is delayed.",
    );
  }
  async function resendCode() {
    if (busy() || mailSeconds() || retrySeconds()) return;
    setBusy(true);
    setError("");
    try {
      await requestCode(email().trim());
    } catch (err) {
      clearProof();
      setInfo("");
      failed(err);
    } finally {
      setBusy(false);
    }
  }
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    return submitForm(event.currentTarget as HTMLFormElement);
  }
  async function submitForm(formElement: HTMLFormElement, returnedCode?: string) {
    if (
      busy() ||
      (!props.user && retrySeconds()) ||
      (mode() === "email" && mailSeconds())
    )
      return;
    const requestedDraft = formElement.querySelector<HTMLInputElement>(
      'input[name="offerGuestCopy"]:checked',
    )
      ? props.guestDraft
      : undefined;
    const signingOut = !!props.user;
    setError("");
    setBusy(true);
    try {
      await flushTextDrafts();
      if (!formElement.isConnected || signingOut !== !!props.user) return;
      if (signingOut) return await props.onLogout();
      if (requestedDraft && requestedDraft !== props.guestDraft)
        throw Error("Your guest draft changed. Review it before signing in.");
      const form = new FormData(formElement);
      const address = String(form.get("email") ?? email()).trim();
      setEmail(address);
      if (mode() === "email" || mode() === "reset") {
        const reset = mode() === "reset";
        if (!reset) return await requestCode(address);
        await call("auth_email", { email: address, reset });
        change("password");
        setInfo("If an account exists, a password reset link is on its way.");
        return;
      }
      if (mode() === "otp" || mode() === "browser") {
        const user = await call("auth_code", {
          email: mode() === "browser" ? null : address,
          code: returnedCode ?? String(form.get("code")).trim(),
          ...(browserAttempt && mode() === "browser" ? { attempt: browserAttempt } : {}),
        });
        props.onLogin(user, requestedDraft);
        return;
      }
      const password = String(form.get("password"));
      if (signup() && password !== form.get("confirm"))
        throw Error("The passwords do not match.");
      for (const input of formElement.querySelectorAll<HTMLInputElement>(
        'input[type="password"]',
      )) {
        input.value = "";
      }
      const user = await call("auth_login", {
        email: String(form.get("email")).trim(),
        password,
        signup: signup(),
      });
      props.onLogin(user, requestedDraft);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div class="account-page">
      <form
        ref={form}
        class="ow-account"
        onSubmit={submit}
        onKeyDown={keyboard}
      >
        <img src="/brand/lockup.png" alt="Omniwright" class="brand-lockup" />
        <Show
          when={props.user}
          fallback={
            <>
              <Show when={props.reason}>
                <div class="account-lock">
                  <LockKeyhole size={15} />
                  {props.reason}
                </div>
              </Show>
              <h1 tabindex="-1">
                {mode() === "browser"
                  ? "Continue from browser"
                  : mode() === "reset"
                    ? "Reset password"
                    : mode() === "otp"
                      ? "Check your email"
                      : mode() === "email"
                        ? "Get a sign-in code"
                        : signup()
                          ? "Create your account"
                          : "Sign in to Omniwright"}
              </h1>
              <Show when={mode() === "password"}>
                <p>
                  Unlock plugins, extra provider accounts, API connections and
                  orchestrators.
                </p>
                <div class="account-alternatives">
                  <button
                    type="button"
                    class="button button-outline"
                    disabled={busy() || retrySeconds() > 0}
                    onClick={() => browser("google")}
                  >
                    Continue with Google
                  </button>
                  <button
                    type="button"
                    class="button button-outline"
                    disabled={busy()}
                    onClick={() => change("email")}
                  >
                    Email code
                  </button>
                </div>
                <button type="button" class="button button-ghost" disabled={busy()}
                  onClick={() => change("browser")}>
                  Enter a desktop sign-in code
                </button>
                <div class="account-divider">or use a password</div>
              </Show>
              <Show when={info()}>
                <p role="status">{info()}</p>
              </Show>
              <Show when={mode() === "browser"}>
                <p>
                  {browserAttempt
                    ? "Finish signing in in your browser. If the app does not return automatically, paste the desktop code here within two minutes."
                    : "Paste the single-use desktop code from your browser."}
                </p>
              </Show>
              <Show
                when={mode() === "otp" || mode() === "browser"}
                fallback={
                  <label>
                    Email
                    <input
                      name="email"
                      value={email()}
                      onInput={(e) => setEmail(e.currentTarget.value)}
                      type="email"
                      autocomplete="username"
                      required
                      maxLength={254}
                      placeholder="you@example.com"
                    />
                  </label>
                }
              >
                <label>
                  {mode() === "otp" ? "Email code" : "Desktop sign-in code"}
                  <input
                    name="code"
                    type="text"
                    inputmode={mode() === "otp" ? "numeric" : "text"}
                    autocomplete="one-time-code"
                    spellcheck={false}
                    required
                    maxlength={mode() === "otp" ? 8 : 43}
                  />
                </label>
              </Show>
              <Show when={mode() === "password"}>
                <label>
                  Password
                  <input
                    name="password"
                    type="password"
                    autocomplete={
                      signup() ? "new-password" : "current-password"
                    }
                    required
                    minLength={12}
                    maxLength={128}
                    placeholder="12 to 128 characters"
                  />
                </label>
              </Show>
              <Show when={signup()}>
                <label>
                  Confirm password
                  <input
                    name="confirm"
                    type="password"
                    autocomplete="new-password"
                    required
                    minLength={12}
                    maxLength={128}
                  />
                </label>
              </Show>
            </>
          }
        >
          {(user) => (
            <>
              <div class="account-lock">
                <UserRoundCheck size={16} /> Signed in
              </div>
              <h1 tabindex="-1">Omniwright account</h1>
              <strong>{user().email}</strong>
              <p>
                Plugins, extra accounts, APIs and orchestrators are available.
                Signing out keeps your local chats and projects on this device.
                Sign back in with this account to reopen them.
              </p>
            </>
          )}
        </Show>
        <Show
          when={
            !props.user &&
            props.guestDraft?.trim() &&
            ["password", "otp", "browser"].includes(mode())
          }
        >
          <label class="guest-copy">
            <input name="offerGuestCopy" type="checkbox" disabled={busy()} />
            Offer to copy my guest draft in Chat after sign-in. Text only.
          </label>
        </Show>
        <Show when={error()}>
          <p role="alert">{error()}</p>
        </Show>
        <button
          class="button button-primary"
          type="submit"
          disabled={
            busy() ||
            (!props.user && retrySeconds() > 0) ||
            (mode() === "email" && mailSeconds() > 0)
          }
        >
          {busy()
            ? "Please wait…"
            : !props.user && retrySeconds() > 0
              ? "Try again in " + retrySeconds() + "s"
              : props.user
                ? "Sign out of Omniwright"
                : mode() === "reset"
                  ? "Send reset link"
                  : mode() === "email"
                    ? "Send code"
                    : mode() === "otp" || mode() === "browser"
                      ? "Continue"
                      : signup()
                        ? "Create account"
                        : "Sign in"}
          <ArrowRight size={16} />
        </button>
        <Show when={!props.user && mode() === "otp"}>
          <button
            type="button"
            class="button button-ghost"
            disabled={busy() || mailSeconds() > 0 || retrySeconds() > 0}
            onClick={resendCode}
          >
            {mailSeconds() > 0
              ? "Send another code in " + mailSeconds() + "s"
              : "Send another code"}
          </button>
        </Show>
        <Show when={!props.user}>
          <Show
            when={mode() === "password"}
            fallback={
              <button
                class="button button-ghost"
                type="button"
                disabled={busy()}
                onClick={() => change("password")}
              >
                Back to sign in
              </button>
            }
          >
            <button
              class="button button-ghost"
              type="button"
              disabled={busy()}
              onClick={() => {
                setError("");
                setInfo("");
                setSignup(!signup());
              }}
            >
              {signup()
                ? "Already have an account? Sign in"
                : "Create an account"}
            </button>
            <Show when={!signup()}>
              <button
                type="button"
                class="button button-ghost"
                disabled={busy()}
                onClick={() => change("reset")}
              >
                Forgot password?
              </button>
            </Show>
          </Show>
          <div class="account-guest">
            <p>Guests can chat with one account per provider.</p>
            <Show when={props.onOutline}>
              <p>
                {props.reason} requires a signed-in account to keep work and
                permissions separate.
              </p>
              <button
                type="button"
                class="button button-outline"
                disabled={busy()}
                onClick={() => props.onOutline?.()}
              >
                Plan in chat only
              </button>
            </Show>
            <button
              class="button button-ghost"
              type="button"
              disabled={busy()}
              onClick={props.onChat}
            >
              Continue as guest
            </button>
          </div>
        </Show>
      </form>
    </div>
  );
}
