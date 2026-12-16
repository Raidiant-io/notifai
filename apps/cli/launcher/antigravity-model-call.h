/* Antigravity's later model calls (macOS and Linux).
 *
 * Antigravity runs its PreInvocation hook before every model call, not once a
 * turn: `invocationNum` is 0 on the first call of a turn and 1, 2, ... after
 * each round of tool results, and a subagent's calls arrive the same way with
 * its own `conversationId` under the root's `rootConversationId`. Notifai's
 * prompt hook (`hook user-prompt-submit --harness antigravity`) has work only
 * on a root conversation's first call. Every other call ends here, silent,
 * with exit 0, before the runtime starts: a turn of thirty tool calls no
 * longer starts the runtime thirty times (about 160 ms each on an Apple
 * silicon Mac).
 *
 * The rule is the runtime's own (`antigravityHookEnvelope` in
 * src/antigravity-hooks.ts), with one exception that keeps the runtime: a
 * conversation Notifai has input staged for, which it marks with the file
 * `<state>/run/antigravity-inputs/<conversationId>` (src/antigravity-model-call.ts).
 * Input that cannot be read whole, or that says anything else, goes to the
 * runtime unchanged. */

#define ANTIGRAVITY_INPUTS_DIRECTORY "run/antigravity-inputs"

/* A conversation id as Antigravity writes them: short, and safe in a path. */
static int antigravity_conversation_id(const char *value) {
    size_t n = strlen(value);
    if (n == 0 || n > 64) return 0;
    for (size_t i = 0; i < n; i++)
        if (!isalnum((unsigned char)value[i]) && value[i] != '-' && value[i] != '_') return 0;
    return 1;
}

static int antigravity_prompt_hook(int argc, char **argv) {
    char harness[32];
    return argc >= 3 && !strcmp(argv[1], "hook") && !strcmp(argv[2], "user-prompt-submit") &&
        harness_argument(argc, argv, harness, sizeof(harness)) && !strcmp(harness, "antigravity");
}

/* 1 when this model call has nothing for the runtime: a later call of a turn,
 * or a subagent's call, for a conversation with no staged input. */
static int antigravity_quiet_model_call(const ingress_input *input) {
    if (!input->ended || !input->data) return 0;
    char conversation[96], root[96], invocation[32];
    if (json_field(input->data, input->length, "conversationId", conversation, sizeof(conversation)) != 1 ||
        !antigravity_conversation_id(conversation)) return 0;
    int rooted = json_field(input->data, input->length, "rootConversationId", root, sizeof(root));
    if (rooted < 0) return 0;
    int child = rooted == 1 && root[0] && strcmp(root, conversation);
    if (!child) {
        if (json_field(input->data, input->length, "invocationNum", invocation, sizeof(invocation)) != 2) return 0;
        char *end = NULL;
        long number = strtol(invocation, &end, 10);
        if (!end || *end || number <= 0) return 0;
    }
    char state[PATH_MAX], marker[PATH_MAX];
    if (!state_directory(state, sizeof(state)) ||
        snprintf(marker, sizeof(marker), "%s/" ANTIGRAVITY_INPUTS_DIRECTORY "/%s", state, conversation) >= (int)sizeof(marker))
        return 0;
    struct stat info;
    if (!lstat(marker, &info)) return 0;
    return errno == ENOENT;
}
