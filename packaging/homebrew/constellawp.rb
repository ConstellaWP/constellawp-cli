# frozen_string_literal: true

# Homebrew formula for the ConstellaWP CLI, for a tap such as
# github.com/<account>/homebrew-tap, in Formula/constellawp.rb.
#
# After each release is live on npm, refresh url and sha256 with:
#   node scripts/update-formula.mjs <version>
# then copy this file to the tap. RELEASING.md has the whole procedure.
class Constellawp < Formula
  desc "Command-line client for ConstellaWP, the WordPress fleet maintenance service"
  homepage "https://constellawp.com"
  url "https://registry.npmjs.org/constellawp/-/constellawp-0.1.0.tgz"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"
  license "MIT"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec.glob("bin/*")
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/constellawp --version")

    # Not logged in: exit code 5, and the way to log in.
    ENV["XDG_CONFIG_HOME"] = testpath/"config"
    output = shell_output("#{bin}/cswp sites list 2>&1", 5)
    assert_match "You are not logged in", output
  end
end
