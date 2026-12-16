import { createFileRoute, Link } from "@tanstack/react-router"

import { CookiePreferencesButton } from "@/components/CookiePreferencesButton"
import { absoluteUrl, createSeoHead } from "@/lib/seo"

export const Route = createFileRoute("/cookie-policy")({
  head: () => {
    const description = "How PistonPost uses cookies, local storage, and similar technologies."
    return createSeoHead({
      title: "Cookie Policy · PistonPost",
      description,
      path: "/cookie-policy",
      twitterCard: "summary",
      jsonLd: {
        "@context": "https://schema.org",
        "@type": "WebPage",
        "@id": absoluteUrl("/cookie-policy"),
        url: absoluteUrl("/cookie-policy"),
        name: "PistonPost cookie policy",
        description,
      },
    })
  },
  component: CookiePolicyPage,
})

function CookiePolicyPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 sm:px-6 sm:py-20">
      <article className="typeset typeset-post">
        <h1>Cookie Policy</h1>
        <p>Last updated: December 9, 2026.</p>
        <p>
          This policy describes the cookies, browser storage, and similar technologies PistonPost
          currently uses. PostHog analytics cookies stay off unless you allow them. Authentication,
          security, and preferences you request can still use the technologies listed below.
        </p>

        <h2>Cookies PistonPost can set</h2>
        <p>
          Better Auth cookie names normally start with <code>pistonpost.</code>. Secure production
          cookies add the <code>__Secure-</code> prefix. A large encrypted value can be split across
          numbered cookie chunks.
        </p>
        <div className="typeset-scroll" role="region" aria-label="Cookies PistonPost can set">
          <table className="w-full max-w-none">
            <thead>
              <tr>
                <th>Cookie name or pattern</th>
                <th>Purpose</th>
                <th>Typical lifetime</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>pistonpost.session_token</code> and <code>_multi-*</code> variants
                </td>
                <td>Keeps the current account, and any additional saved sessions, signed in.</td>
                <td>Up to 7 days, or the browser session when remember me is off.</td>
              </tr>
              <tr>
                <td>
                  <code>pistonpost.dont_remember</code>
                </td>
                <td>Tells the authentication system to use session-only sign-in cookies.</td>
                <td>Browser session.</td>
              </tr>
              <tr>
                <td>
                  <code>pistonpost.two_factor</code>
                </td>
                <td>Completes a two-factor sign-in.</td>
                <td>10 minutes.</td>
              </tr>
              <tr>
                <td>
                  <code>pistonpost.trust_device</code>
                </td>
                <td>Remembers a device after you choose to trust it during two-factor sign-in.</td>
                <td>30 days.</td>
              </tr>
              <tr>
                <td>
                  <code>pistonpost.better-auth-passkey</code>
                </td>
                <td>Stores a temporary passkey challenge.</td>
                <td>Browser session and cleared after the passkey flow.</td>
              </tr>
              <tr>
                <td>
                  <code>pistonpost.admin_session</code>
                </td>
                <td>Lets an authorized administrator return from an impersonation session.</td>
                <td>Up to 7 days and cleared after returning from impersonation.</td>
              </tr>
              <tr>
                <td>
                  <code>better-auth.last_used_login_method</code>
                </td>
                <td>Remembers the sign-in method last used in this browser.</td>
                <td>30 days.</td>
              </tr>
              <tr>
                <td>
                  <code>ph_</code> followed by the PostHog project key and <code>_posthog</code>
                </td>
                <td>
                  Set only after you accept analytics. Holds a random PostHog visitor ID and the
                  current analytics session.
                </td>
                <td>365 days, or until you decline analytics.</td>
              </tr>
              <tr>
                <td>
                  <code>sidebar_state</code>
                </td>
                <td>Remembers whether you collapsed the navigation sidebar.</td>
                <td>7 days.</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h2>Local storage</h2>
        <p>
          The <code>theme</code> local-storage entry remembers your light, dark, or system theme
          choice. It stays until you change it, clear site data, or remove it through your browser.
        </p>
        <p>
          A <code>__ph_opt_in_out_</code> entry followed by the PostHog project key records whether
          you accepted or declined analytics cookies. A companion entry ending in{" "}
          <code>_out_at</code> records when you last declined so other tabs can honor that choice.
          Neither entry contains a visitor ID. Both stay until you clear site data.
        </p>
        <p>
          After you accept analytics, PostHog also keeps copies of its visitor and session IDs in
          local and session storage entries that start with <code>ph_</code>. Declining removes them
          together with the PostHog cookie.
        </p>

        <p>
          The <code>pistonpost.composer-draft.v1</code> entry saves text and post details for
          recovery for seven days after the last local save. It does not save selected images,
          videos, or upload progress. The <code>pistonpost.local-account</code> entry keeps that
          draft tied to your account. Signing out or changing accounts clears the previous
          account&apos;s draft.
        </p>
        <h2>Shared files and offline storage</h2>
        <p>
          When you share text, links, or images into PistonPost, the <code>pistonpost-local</code>
          IndexedDB database holds them on this device for up to one hour. It keeps at most three
          pending shares, each with up to 20 images and 50 MB of files. A new share replaces the
          oldest pending one. An anonymous share follows your first sign-in. Signing in to a
          different account clears shares belonging to the previous account. Adding or discarding a
          share removes its temporary record.
        </p>
        <p>
          The same database records which account turned on push notifications in this browser. If a
          different account signs in, PistonPost turns push off for this browser. Turning push off
          removes the record.
        </p>
        <p>
          Shared images can contain their original metadata while stored locally. The composer
          cleans them before upload. Expired drafts and shares are removed when PistonPost next
          checks its local storage, so closing the app does not guarantee immediate deletion.
          Clearing site data removes this browser storage.
        </p>
        <p>
          The service worker caches only a generic offline page and its styles and script. It does
          not cache feeds, account pages, API responses, or media for offline use. The offline page
          remains until replaced by an update or removed with site data.
        </p>

        <h2>Better Auth Sentinel fingerprinting</h2>
        <p>
          Better Auth Sentinel is a security service, not optional analytics. It derives a visitor
          identifier from browser and device signals, sends those signals and the current page URL
          to Better Auth Infrastructure, and attaches an identifier to authentication requests. This
          helps detect bots, credential stuffing, and suspicious sign-ins. Sentinel does not depend
          on your PostHog analytics choice.
        </p>
        <p>
          The signals can include browser, platform, language, time zone, screen, hardware, font,
          canvas, WebGL, audio, plugin, storage-availability, automation, and network-connection
          characteristics. Sentinel also processes the network address and approximate location
          associated with the request. Read the <Link to="/privacy">Privacy Policy</Link> for more
          detail.
        </p>

        <h2>PostHog analytics</h2>
        <p>
          PostHog receives pseudonymous page views, masked clicks and form interactions, product
          actions such as posting or following, and unexpected application errors, all labeled with
          broad route categories such as post, tag, or profile. The{" "}
          <Link to="/privacy">Privacy Policy</Link> lists what each event contains. Temporary
          identifiers and standard browser or device properties may be included. Dynamic post IDs,
          tag names, usernames, page titles, referrers, query strings, element text, and page
          content are removed before an event is sent. Events ask PostHog to skip location lookup,
          so they do not gain a city, postcode, or coordinates.
        </p>
        <p>
          Until you answer the cookie banner, PostHog sends and stores nothing. If you accept,
          PostHog stores a random visitor ID in the cookie and storage entries listed above, so it
          can tell repeat visits and sessions apart. If you decline, PostHog stores nothing in your
          browser. Events are then sent without a visitor ID, and PostHog groups them with a daily
          one-way hash of the network address and browser details. PostHog does not keep the hash
          inputs. A browser Do Not Track signal counts as declining. Session replay, heatmaps,
          person profiles, feature flags, and surveys are disabled.
        </p>

        <h2>Cookie-free post-view processing</h2>
        <p>
          Post view counting does not set a cookie. PistonPost briefly processes the network address
          to create a one-way rate-limit key that reduces repeated counts. The post record keeps an
          aggregate total, not a list of viewers. Cloudflare Analytics Engine also receives
          aggregate post-view and operational events without a viewer identity.
        </p>

        <h2>Change your choice</h2>
        <p>
          When PostHog analytics is configured, you can reopen the cookie banner and change your
          choice at any time. Clearing site data can sign you out and reset saved preferences.
        </p>
        <div className="not-typeset mt-4">
          <CookiePreferencesButton />
        </div>

        <h2>Changes and contact</h2>
        <p>
          We may update this policy when the service changes. The date at the top shows when this
          version took effect. Questions about cookies or analytics can be sent to{" "}
          <a href="mailto:support@pistonmaster.net">support@pistonmaster.net</a>. You can also read
          the <Link to="/terms">Terms of Service</Link>.
        </p>
      </article>
    </main>
  )
}
