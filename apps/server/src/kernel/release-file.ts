/**
 * The workflow files that release or deploy, by name: `release.yml`, `deploy-web.yml`; `publish.yml` is a release's own step.
 * The sources are read by Postgres (`~`) as well as here.
 */
export const RELEASE_OR_DEPLOY_FILE = /(^|-)(release|deploy)(-|\.)/
/** One that publishes releases: whether a run of it released anything is what GitHub's releases say. */
export const RELEASE_ONLY_FILE = /(^|-)release(-|\.)/
/** One that deploys: whether a run of it released anything is what its jobs' steps say. */
export const DEPLOY_FILE = /(^|-)deploy(-|\.)/
