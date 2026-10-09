export function RewardEmailReadiness() {
  return <div className="reward-review-warning" role="note" aria-label="Email delivery">
    <strong>Email delivery is manual</strong>
    <span>NodeHub has no connected email sender. Copy the draft and send it from your email app. Mark sent records your confirmation; NodeHub cannot verify delivery.</span>
  </div>;
}
