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

/** The hook's look at a command that may delete a worktree or a branch, in Perl. What's another chat's goes only by the
 * storage tool, which knows whose each is and what it holds. So it reads the command as its shell would: word by word,
 * with its variables, cds and subshells. Apart, as compiling it for every command would slow them all. */
const GUARD = String.raw`our $cwd = $hook->{cwd} || ""; my %var; my $tries = 0;
my ($own) = (($ENV{CLAUDE_PROJECT_DIR} || $cwd) =~ m{/\.machinefish/worktrees/([^/]+)}, "-");
# All a word may be; * for a variable or an output that can't be known.
sub any {
  my ($w) = @_;
  return $w unless $w =~ /^(.*?)\x01(\w+)\x01(.*)$/s;
  my ($before, $name, $after) = ($1, $2, $3);
  my @all = $var{$name} ? @{$var{$name}} : $ENV{$name} || "*";
  # Each use of a loop's variable multiplies them.
  @all = "*" if ($tries += @all) > 500;
  map { any("$before$_$after") } @all;
}
sub parts {
  my ($path, @parts) = $_[0] =~ m{^/} ? $_[0] : "$cwd/$_[0]";
  for (split m{/+}, $path) { $_ eq ".." ? pop @parts : push @parts, $_ unless $_ eq "" || $_ eq "." }
  shift @parts if @parts && $parts[0] eq "private"; # macOS has /tmp and /var there
  @parts;
}
my @trees = parts("$ENV{HOME}/.machinefish/worktrees");
my $temp = join "|", map { quotemeta join "/", parts($_) } "/tmp", "/var/folders", $ENV{TMPDIR} || "/tmp";
# Whether the path, which may have wildcards, is a folder the worktrees are in, or one of them that isn't the chat's.
sub others {
  my @parts = parts($_[0]);
  for my $name (@trees) {
    return 1 unless @parts;
    my $part = quotemeta shift @parts;
    return if $part =~ /^\\[*?]/ && $name =~ /^\./;
    $part =~ s/\\\*/.*/g; $part =~ s/\\\?|\\\[.*?\\\]/./g;
    $part =~ s/\\\{(.*?)\\\}/my $of = $1; $of =~ s|\\,|\x7c|g; "(?:$of)"/ge;
    return if $name !~ /^$part$/i;
  }
  !@parts || $parts[0] ne $own;
}
sub deletes {
  my @w = @_;
  while (@w) {
    if ($w[0] =~ /^(\w+)=(.*)$/s) { $var{$1} = [any($2)]; shift @w }
    elsif ($w[0] =~ /^(?:then|do|else|elif|if|while|until|!|\{|time|env|exec|command|sudo|nohup|nice|export|local)$/) {
      shift @w; shift @w while @w && $w[0] =~ /^(?:-|\d+$)/ }
    else { last }
  }
  my ($cmd, @a) = map { any($_) } @w;
  $cmd =~ s{.*/}{};
  if ($cmd eq "for") { $var{$a[0]} = [@a[2 .. $#a]]; return }
  if ($cmd =~ /^(?:cd|pushd)$/) { $cwd = "/" . join "/", parts((grep { !/^-/ } @a)[0] || $ENV{HOME}); return }
  return reads(join " ", @a) if $cmd eq "eval";
  if ($cmd =~ /^(?:ba|z|da)?sh$/) { while (@a) { return reads($a[0]) if shift(@a) =~ /^-\w*c$/ } return }
  my $in = $cwd;
  if ($cmd eq "git") {
    while (@a && $a[0] =~ /^-/) {
      my $o = shift @a;
      $in = "/" . join "/", parts($a[0]) if $o eq "-C";
      shift @a if $o =~ /^(?:-[Cc]|--git-dir|--work-tree)$/;
    }
    $cmd = shift @a;
    $cmd .= " " . shift @a if $cmd eq "worktree";
  }
  my $flags = join " ", "", grep { /^-/ } @a;
  @a = grep { !/^-/ } @a;
  local $cwd = $in;
  return $flags =~ / (?:-\w*[rR]|--recursive)/ && grep { others($_) } grep { $_ ne "" } @a if $cmd eq "rm";
  my $force = $flags =~ / (?:-\w*f|--force)/;
  return $force if $cmd eq "worktree prune";
  # Git takes the end of a worktree's path for it too. One in a temporary folder is an agent's own scratch.
  return grep { m{^(?:(?:[^/].*/)?worktrees/)?([0-9a-f]{8})$} ? $1 ne $own : others($_)
    || $force && join("/", parts($_), "") !~ m{^(?:\Q@{[join "/", @trees, $own]}\E/|(?:$temp)/.)} } @a if $cmd eq "worktree remove";
  $cmd eq "branch" && ($flags =~ / -\w*D/ || $force && $flags =~ / (?:-\w*d|--delete)/)
    && grep { m{^machinefish/(.*)} && $1 ne $own } @a;
}
my $sub = qr/(\((?:[^()]|(?-1))*\))/;
# Whether a command in the text deletes what it mustn't.
sub reads {
  my ($text) = @_;
  my ($w, $to, $bad, @w, @ends, @dirs);
  my $inner = sub { my $dir = $cwd; $bad ||= reads($_[0]); $cwd = $dir; "*" };
  my $word = sub { if (defined $w) { push @w, $w unless $to; undef $to } undef $w };
  my $run = sub { $word->(); undef $to; $bad ||= @w && deletes(@w); @w = () };
  my $fill = sub {
    my ($s) = @_;
    $s =~ s{\\([\$"\x60\\\n])|\$$sub|\x60([^\x60]*)\x60|\$(?:(\w+)|\{(\w+)[^\}]*\})}
      {defined $1 ? $1 eq "\n" ? "" : $1 : defined $2 ? $inner->(substr $2, 1, -1) : defined $3 ? $inner->($3)
        : "\x01" . (defined $4 ? $4 : $5) . "\x01"}ge;
    $s;
  };
  for ($text) {
    while (!$bad && !/\G\z/gc) {
      if (/\G\\(.)/gcs) { $w .= $1 if $1 ne "\n" }
      elsif (/\G\x27([^\x27]*)\x27/gc) { $w .= $1 }
      elsif (/\G"((?:\\.|[^"\\])*)"/gcs || /\G(\$$sub|\x60[^\x60]*\x60|\$\w+|\$\{[^\}]*\})/gc) { $w .= $fill->("$1") }
      elsif (/\G<<(?!<)-?\s*[\\"\x27]?([\w.-]+)["\x27]?/gc) { push @ends, $1; $word->() }
      elsif (/\G(?:&>+|[<>]+[&|]?)/gc) { undef $w if $w =~ /^\d+$/; $word->(); $to = 1 }
      elsif (/\G\n/gc) { $run->(); for my $end (splice @ends) { /\G(?:.*\n)*?\t*\Q$end\E(?=\n|\z)/gc } }
      elsif (/\G\s+/gc) { $word->() }
      elsif (/\G\(/gc) { $run->(); push @dirs, $cwd }
      elsif (/\G\)/gc) { $run->(); $cwd = pop @dirs if @dirs }
      elsif (/\G[;&|]+/gc) { $run->() }
      elsif (!defined $w && /\G\#[^\n]*/gc) {}
      elsif ((!defined $w || $w =~ /^\w+=$/) && /\G~(?=[\/\s;&|)]|\z)/gc) { $w .= "\x01HOME\x01" }
      elsif (/\G([\w.\/,:=+\@%^*?-]+|.)/gcs) { $w .= $1 }
    }
  }
  $run->();
  $bad;
}
deny("That would delete worktrees or a branch that aren't this chat's. Use machinefish's storage tool, which knows " .
  "whose each is and what it holds; without that tool, leave them and tell the user.") if reads($in->{command});`

/** A Claude hook, in Perl as Node takes several times as long to start: tests and builds take turns, and a sleep that
 * waits on nothing is refused, as is deleting other chats' worktrees and branches. For all but that it looks at the
 * command without its quoted text, heredocs, comments and redirections; it never rewrites it, only adds a line ahead. */
const HOOK = String.raw`use JSON::PP; use Fcntl;
my ($dir, $slots, $max, $take, $guard) = @ARGV; local $/;
my $hook = decode_json(<STDIN>); my $in = $hook->{tool_input};
sub deny {
  print encode_json({ hookSpecificOutput => { hookEventName => "PreToolUse", permissionDecision => "deny",
    permissionDecisionReason => $_[0] } });
  exit;
}
if ($in->{command} =~ /\b(?:rm|worktree|branch)\b/) { local $SIG{ALRM} = sub { die }; alarm 1; eval $guard; alarm 0 }
$_ = $in->{command};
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
  deny("Don't sleep to wait. Wait on the thing itself (machinefish wait for workers, gh run watch for CI, until " .
    "<check>; do sleep 1; done for a server), or run the slow command with run_in_background and go on: you're told " .
    "when it ends.");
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
      command: `${['perl', '-e', quote(HOOK), quote(LOCKS), SLOTS, MAX_WAIT_S, quote(TAKE), quote(GUARD)].join(' ')} || true`,
    },
  ],
}
