import { MatcherPatternPathStatic } from 'vue-router/experimental'
import type { EmptyParams } from 'vue-router/experimental'

/** A static path matcher that accepts one trailing slash, as the classic router does without `strict`. */
export class StaticPathMatcher extends MatcherPatternPathStatic {
  override match (path: string): EmptyParams | null {
    return super.match(path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path)
  }
}
