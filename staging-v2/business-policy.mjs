// Proposed pricing only. No billing or distribution side effects.
export const plans = Object.freeze({starter:0,artist:999,producer:1999,label:4999});
export function quote(plan, months=1) {
 if (!Object.hasOwn(plans,plan)||!Number.isSafeInteger(months)||months<1||months>12) throw Error('Invalid plan or period');
 return {currency:'USD',amountCents:plans[plan]*months,mode:'estimate',checkoutEnabled:false};
}
export function distributionEligibility(release) {
 const blockers=[];
 if(release?.rightsVerified!==true) blockers.push('RIGHTS_UNVERIFIED');
 if(release?.metadataVerified!==true) blockers.push('METADATA_UNVERIFIED');
 if(release?.mastersVerified!==true) blockers.push('MASTERS_UNVERIFIED');
 if(release?.aiOrigin!=='none') blockers.push('AI_POLICY_REVIEW_REQUIRED');
 if(release?.providerContractVerified!==true) blockers.push('PROVIDER_CONTRACT_UNVERIFIED');
 if(release?.approved!==true) blockers.push('APPROVAL_REQUIRED');
 return {eligibleForReview:blockers.length===0,blockers,submissionEnabled:false,published:false};
}
