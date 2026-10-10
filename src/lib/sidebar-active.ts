export function mostSpecificSidebarHref(pathname: string | null, hrefs: readonly string[]): string | undefined {
  return hrefs.filter(href => pathname === href || href !== '/dashboard' && pathname?.startsWith(href + '/'))
    .sort((a, b) => b.length - a.length)[0];
}
