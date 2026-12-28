# Prints a wrangler.toml without the `routes` list of [env.production], so a deploy uploads the
# Worker and leaves its attached custom domain alone.
/^\[/ { production = ($0 ~ /^\[env\.production\]/) }
production && /^routes[ \t]*=/ { skip = 1 }
!skip { print }
skip && /\][ \t]*(#.*)?$/ { skip = 0 }
