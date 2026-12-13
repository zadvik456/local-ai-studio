#!/bin/sh
# Fix empty node_modules/.bin when symlinks don't work (e.g. exFAT/Ventoy USB)
BINDIR="$(dirname "$0")/node_modules/.bin"
PKGDIR="$(dirname "$0")/node_modules"
NODE_BIN="$(dirname "$0")/../../app/tools/node-linux/bin/node"

mkdir -p "$BINDIR"

# Scan package.json for bin entries and create wrappers
scan_bins() {
  local pkg="$PKGDIR/$1/package.json"
  [ -f "$pkg" ] || return 0
  local bins
  bins=$(node -e "
    const p = require('$pkg');
    const bins = p.bin || {};
    if (typeof bins === 'string') {
      console.log('$1|' + bins);
    } else {
      for (const [k, v] of Object.entries(bins)) console.log(k + '|' + v);
    }
  " 2>/dev/null)
  echo "$bins" | while IFS='|' read -r name path; do
    [ -z "$name" ] && continue
    wrapper="$BINDIR/$name"
    if [ ! -x "$wrapper" ] && [ ! -f "${wrapper}.cmd" ]; then
      cat > "$wrapper" << WRAP
#!/bin/sh
exec "$NODE_BIN" "$PKGDIR/$1/$path" "\$@"
WRAP
      chmod +x "$wrapper"
      # Windows .cmd wrapper
      {
        echo '@echo off'
        echo '"%~dp0..\\..\\..\\app\\tools\\node-win\\node.exe" "%~dp0..\\$1\\${path}" %*'
      } > "${wrapper}.cmd"
      echo "  Wrote $name"
    fi
  done
}

# Read deps from package.json
DEPS=$(node -e "
  const p = require('$(dirname "$0")/package.json');
  const all = {...p.dependencies, ...p.devDependencies};
  console.log(Object.keys(all).join('\n'));
" 2>/dev/null)

echo "Scanning dependencies for bin wrappers..."
echo "$DEPS" | while IFS= read -r dep; do
  [ -z "$dep" ] && continue
  scan_bins "$dep"
done
echo "Done."
