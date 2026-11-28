# Sanad matching policy: employer exclusions

Current and excluded employers use normalized exact keys or containment of a shorter whole phrase with at least one non-generic token. This deliberately conservative rule means excluding `Acme` also excludes `Acme Trading`, even when they could be distinct employers. Over-exclusion is the accepted direction.

Containment preserves word boundaries and phrase order; it does not match arbitrary unordered tokens. Generic industry words alone do not trigger containment exclusions.
