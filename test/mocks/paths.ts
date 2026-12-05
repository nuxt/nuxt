import { joinURL } from 'ufo'

export const baseURL = () => '/'
export const buildAssetsDir = '/_nuxt/'
export const buildId = 'test'
export const buildAssetsURL = (url: string) => joinURL(buildAssetsDir, url)
export const publicAssetsURL = (...path: string[]) => joinURL('/', ...path)
