#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="personal-512603"
REGION="europe-west3"
BUCKET="${PROJECT_ID}-easyhost-builds-eu"
REPOSITORY="apps"
SA_NAME="easyhost-builder"
SA="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

gcloud config set project "$PROJECT_ID"

gcloud services enable cloudbuild.googleapis.com artifactregistry.googleapis.com storage.googleapis.com

if ! gcloud storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://${BUCKET}" --location="$REGION" --uniform-bucket-level-access
fi
echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":1,"matchesPrefix":["sources/","log-"]}}]}' > lifecycle.json
gcloud storage buckets update "gs://${BUCKET}" --lifecycle-file=lifecycle.json
rm lifecycle.json

if ! gcloud iam service-accounts describe "$SA" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$SA_NAME" --display-name="Reverhost builder"
fi

gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:${SA}" --role=roles/cloudbuild.builds.editor --condition=None
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:${SA}" --role=roles/logging.logWriter --condition=None
gcloud iam service-accounts add-iam-policy-binding "$SA" --member="serviceAccount:${SA}" --role=roles/iam.serviceAccountUser
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" --member="serviceAccount:${SA}" --role=roles/storage.admin

if ! gcloud artifacts repositories describe "$REPOSITORY" --location="$REGION" >/dev/null 2>&1; then
  gcloud artifacts repositories create "$REPOSITORY" --repository-format=docker --location="$REGION"
fi
echo '[{"name":"delete-untagged","action":{"type":"Delete"},"condition":{"tagState":"untagged","olderThan":"1d"}}]' > cleanup.json
gcloud artifacts repositories set-cleanup-policies "$REPOSITORY" --location="$REGION" --policy=cleanup.json --no-dry-run
rm cleanup.json
gcloud artifacts repositories add-iam-policy-binding "$REPOSITORY" --location="$REGION" --member="serviceAccount:${SA}" --role=roles/artifactregistry.repoAdmin

gcloud iam service-accounts keys create key.json --iam-account="$SA"

echo ""
echo "Add these to the root .env (local and VPS):"
echo ""
echo "GCP_PROJECT_ID=${PROJECT_ID}"
echo "GCB_BUCKET=${BUCKET}"
echo "GCP_SERVICE_ACCOUNT_KEY=$(base64 -w0 key.json)"

rm key.json
