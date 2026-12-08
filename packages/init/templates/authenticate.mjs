// Ravex calls this for every connection. Verify the login token with your app's existing
// session or token check, then return { id } for a signed-in user, or null to reject them.
// Until you change it, every connection is rejected.
let warned = false

export const authenticate = async (handshake) => {
  // Example: const user = await yourSessionCheck(handshake.auth.token)
  //          return user ? { id: String(user.id) } : null
  if (!warned) {
    warned = true
    console.warn('Ravex rejects every connection until you verify users in ravex/authenticate.mjs.')
  }
  return null
}
