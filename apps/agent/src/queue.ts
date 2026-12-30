import os from 'node:os'
import path from 'node:path'

// How many tests or builds run at once here: each already uses several cores, so more only slow each other, and
// everything else, down.
const SLOTS = Math.max(1, Math.floor(os.cpus().length / 4))
// Outside the home folder, which sandboxed runs can't read.
const LOCKS = path.join(os.tmpdir(), `machinefish-queue-${os.userInfo().uid}`)
const MAX_WAIT_S = 240

/** Runs in the command's own shell, ahead of it: takes a slot, waiting a while for one, and lowers the shell's
 * priority (the macOS sandbox refuses that, so there it keeps the agent's, already low). A child holds the slot until
 * that shell ends, or 10 minutes, so what the command leaves running can't keep it. Without a slot, or a file to lock,
 * the command still runs. */
const TAKE = `perl -MPOSIX=setsid -e 'setpriority 0, 0, 10; my $sh = getppid; setpriority 0, $sh, 10;
  my @f = grep { fileno $_ } map { open my $f, "<", $_; $f } @ARGV; my $end = time + ${MAX_WAIT_S};
  while (@f && time < $end) {
    for my $f (@f) {
      next unless flock $f, 6;
      exit if fork; setsid; close $_ for *STDIN, *STDOUT, *STDERR;
      $end = time + 600; select undef, undef, undef, 0.3 while time < $end && kill 0, $sh; exit }
    select undef, undef, undef, 0.3 }'`

/** A Claude hook, in Perl as Node takes several times as long to start: tests and builds take turns, and a sleep that
 * waits on nothing is refused. It looks at the command without its quoted text, heredocs, comments and redirections,
 * and never rewrites it, only adds a line ahead. */
const HOOK = String.raw`use JSON::PP; use Fcntl;
my ($dir, $slots, $max, $take) = @ARGV; local $/;
my $hook = decode_json(<STDIN>); my $in = $hook->{tool_input}; $_ = $in->{command};
s{\\(.) | "(?:\\.|[^"\\])*" | \x27[^\x27]*\x27 | (?<![^\s;&|()])\#[^\n]*
  | (?<!<)<<(?!<)-?\s*[\\"\x27]?([\w.-]+)["\x27]?([^\n]*)\n(?:.*?\n)?\t*\2(?=\n|\z)}
  {defined $3 ? $3 : defined $1 ? $1 eq "\n" ? " " : "_" : substr($&, 0, 1) eq "#" ? "" : "_"}gsex;
s/\d*[<>]+&?\s*[^\s;&|()<>]+|&>+\s*[^\s;&|()]+/ /g;
my $at = qr/(?:^|[;&|(\n]|\b(?:then|do|else|time|env|exec|command|sudo)\s)\s*(?:\w+=\S*\s+)*/;
my $fg = $in->{run_in_background} || /\b(?:until|while)\b/ ? "" : $_;
$fg =~ s/(?:\([^()]*\)|\{[^{}]*\}|[^;&|\n(]*)\s*(?<!&)&(?!&)/;/g;
my %unit = ("" => 1, s => 1, m => 60, h => 3600, d => 86400);
while ($fg =~ /$at (?:\/\S*\/)?sleep\s+(\d*\.?\d+)([smhd]?)(?=[\s;&|)]|$)/gx) {
  next if $1 * $unit{$2} < 10;
  print encode_json({ hookSpecificOutput => { hookEventName => "PreToolUse", permissionDecision => "deny",
    permissionDecisionReason => "Don't sleep to wait. Wait on the thing itself (machinefish wait for workers, gh run " .
      "watch for CI, until <check>; do sleep 1; done for a server), or run the slow command with run_in_background " .
      "and go on: you're told when it ends." } });
  exit;
}
my $flags = qr/(?:\s+(?:run|exec|dlx|x|workspace\s+\S+|-\S+(?:\s+[^\s-]\S*)?))*/;
exit unless /$at (?:timeout\s+\S+\s+)? (?![^;&|\n]*\s--(?:help|version)\b) (?:
  (?:pnpm|npm|yarn|bun) $flags \s+(?:\S+:)?(?:test|build|e2e|package)\b
  | (?:(?:npx|bunx|uvx|pnpm|yarn|bun|npm|uv|poetry) $flags \s+)? (?:\S*\/)?
    (?:vitest|jest|playwright\s+test|mocha|pytest|electron-builder|turbo|webpack|(?:vite|next)\s+build|gradlew?)\b
  | node\s[^;&|\n]*(?:--test|\btest\S*\.[cm]?[jt]s)\b
  | (?:\S*\/)?python3?\s+-m\s+(?:pytest|unittest)\b
  | cargo\s+(?:build|test|check|clippy|run|bench|install)\b | go\s+(?:build|test|vet)\b | swift\s+(?:build|test)\b
  | (?:mvn|make|xcodebuild)(?=[\s;&|)]|$) | docker\s+(?:buildx\s+)?build\b)/x;
# Without a sandbox (Linux lacking bubblewrap), permission rules match commands by how they start.
exit unless $^O eq "darwin" || ($hook->{permission_mode} || "") eq "bypassPermissions"
  || grep { -x "$_/bwrap" } split /:/, $ENV{PATH};
mkdir $dir, 0700; exit unless -d $dir && -o _;
my @locks = map { "$dir/$_" } 1 .. $slots;
for (@locks) { my $f; sysopen($f, $_, O_RDONLY | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0600) && -f $f or exit }
$in->{command} = join(" ", $take, map { "\x27$_\x27" } @locks) . "\n$in->{command}";
my $ms = $in->{timeout} || 120000;
$in->{timeout} = $ms + $max * 1000 > 600000 ? $ms > 600000 ? $ms : 600000 : $ms + $max * 1000
  unless $in->{run_in_background};
print encode_json({ hookSpecificOutput => { hookEventName => "PreToolUse", updatedInput => $in } });`

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

export const TURNS = {
  matcher: 'Bash',
  hooks: [
    {
      type: 'command',
      // Perl's failures exit 2 (a missing module, say), which Claude would take for a refusal.
      command: `${['perl', '-e', quote(HOOK), quote(LOCKS), SLOTS, MAX_WAIT_S, quote(TAKE)].join(' ')} || true`,
    },
  ],
}
