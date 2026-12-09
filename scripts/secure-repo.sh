#!/usr/bin/env bash
# Utwardza ustawienia repozytorium na GitHubie. Uruchamia właściciel (admin) z własnym `gh`.
# Bezpiecznie uruchamiać wielokrotnie: istniejące reguły o tych nazwach są nadpisywane.
#   bash scripts/secure-repo.sh [owner/repo]
set -euo pipefail
REPO="${1:-bogusweb/orca-project-brain}"
R="repos/$REPO"
command -v gh >/dev/null || { echo "Brak gh: brew install gh && gh auth login"; exit 1; }

upsert_ruleset() { # $1 nazwa, $2 json
  local id
  id=$(gh api "$R/rulesets" --jq ".[] | select(.name==\"$1\") | .id" | head -1)
  if [ -n "$id" ]; then gh api -X PUT "$R/rulesets/$id" --input - <<<"$2" >/dev/null; echo "✓ zaktualizowano: $1"
  else gh api -X POST "$R/rulesets" --input - <<<"$2" >/dev/null; echo "✓ utworzono: $1"; fi
}

# 1. main: tylko przez PR, zielone testy, bez force-pusha i usuwania.
#    Reguła "update" blokuje push/merge wszystkim poza adminem repo (czyli właścicielem),
#    a admin może ją ominąć wyłącznie przez merge PR (bypass_mode=pull_request).
upsert_ruleset "main – tylko właściciel merguje" '{
  "name":"main – tylko właściciel merguje","target":"branch","enforcement":"active",
  "conditions":{"ref_name":{"include":["~DEFAULT_BRANCH"],"exclude":[]}},
  "bypass_actors":[{"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"pull_request"}],
  "rules":[
    {"type":"deletion"},{"type":"non_fast_forward"},{"type":"update"},
    {"type":"pull_request","parameters":{"required_approving_review_count":0,"dismiss_stale_reviews_on_push":false,
      "require_code_owner_review":false,"require_last_push_approval":false,"required_review_thread_resolution":false}},
    {"type":"required_status_checks","parameters":{"strict_required_status_checks_policy":false,
      "required_status_checks":[{"context":"test","integration_id":15368}]}}
  ]}'

# 2. Tagi wydań v*: tworzyć/przesuwać/usuwać może tylko admin repo.
upsert_ruleset "tagi wydań v*" '{
  "name":"tagi wydań v*","target":"tag","enforcement":"active",
  "conditions":{"ref_name":{"include":["refs/tags/v*"],"exclude":[]}},
  "bypass_actors":[{"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"always"}],
  "rules":[{"type":"creation"},{"type":"update"},{"type":"deletion"},{"type":"non_fast_forward"}]}'

# 3. Dependabot: alerty + automatyczne poprawki bezpieczeństwa.
gh api -X PUT "$R/vulnerability-alerts" >/dev/null && echo "✓ alerty Dependabota"
gh api -X PUT "$R/automated-security-fixes" >/dev/null && echo "✓ poprawki bezpieczeństwa Dependabota"

# 4. Secret scanning + push protection (włączone już wcześniej, tu tylko utrwalenie).
gh api -X PATCH "$R" --input - >/dev/null <<'J' && echo "✓ secret scanning i push protection"
{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}},
 "delete_branch_on_merge":true}
J

# 5. Actions: GITHUB_TOKEN domyślnie tylko do odczytu, Actions nie zatwierdzają PR-ów.
gh api -X PUT "$R/actions/permissions/workflow" -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false \
  && echo "✓ GITHUB_TOKEN: tylko odczyt"

echo
echo "Gotowe. Podgląd: https://github.com/$REPO/settings/rules"
