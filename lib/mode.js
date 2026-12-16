/**
 * Build mode. Source checkout (this machine) is 'dev'; make-dist rewrites this
 * constant to 'prod' in every distributed package. Production builds cannot
 * enable dev mode through config or environment variables.
 */
export const BUILD_MODE = 'prod'
export const DEV_MODE = BUILD_MODE === 'dev'
