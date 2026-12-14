import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

/**
 * Dev only: a tab opened from /dev/test-accounts keeps its login in this tab
 * (sessionStorage) instead of the whole browser, so several dummy applicants
 * and an organizer can be signed in side by side. Each dummy gets its own
 * storage key: Supabase syncs logins between tabs that share one, which would
 * hand every test tab the most recent sign-in. Never on in a build.
 */
const testAccount = import.meta.env.DEV && typeof window !== 'undefined' ? (() => {
  try {
    const as = new URLSearchParams(window.location.search).get('testAs')
    if (as) window.sessionStorage.setItem('datahacks.testTab', as)
    return window.sessionStorage.getItem('datahacks.testTab')
  } catch {
    return null
  }
})() : null

// PKCE, not the library's default implicit flow: Google sends back a one-time
// ?code= that only the browser which started the sign-in can exchange. With the
// implicit flow, tokens in a link's #access_token= signed anyone who opened it
// into that account (security review, 2026-12-04).
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    flowType: 'pkce',
    ...(testAccount ? { storage: window.sessionStorage, storageKey: `sb-test-${testAccount}` } : {}),
  },
})
