// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

// Printed scorecard PDFs live in a PRIVATE bucket. The site links to its own viewer page
// (/scorecards/<file>.pdf), which hands the browser a short-lived signed URL, so the bytes come
// straight from S3 and never pass through this server. See docs/build-and-deploy.md.
//
// Server-only: never import this from a client component. Nothing here may be NEXT_PUBLIC_.

import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Long on purpose: browsers fetch a large PDF in ranges as the reader scrolls, so a short
 * expiry would break a long reading session.
 */
const SCORECARD_URL_TTL_SECONDS = 3600;

const SCORECARD_FILE = /^[\w.-]+\.pdf$/;

/** Whether a URL segment could name a scorecard. Checked before anything is sent to S3. */
export function isScorecardFile(file: string): boolean {
  return SCORECARD_FILE.test(file);
}

const bucket = () => process.env.SCORECARDS_BUCKET || "lfstats-scorecards";

let client: S3Client | undefined;

/**
 * Its own IAM user and region: the web app's AWS_* variables are for uploads and pictures, and
 * that key has no access to this bucket. Missing keys throw rather than fall back to them,
 * because S3 would answer 403 and every scorecard would look like it doesn't exist.
 */
function getS3Client(): S3Client {
  if (client) return client;
  const accessKeyId = process.env.SCORECARDS_AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.SCORECARDS_AWS_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error(
      "SCORECARDS_AWS_ACCESS_KEY_ID and SCORECARDS_AWS_SECRET_ACCESS_KEY are not configured",
    );
  }
  client = new S3Client({
    region: process.env.SCORECARDS_REGION || "us-east-1",
    credentials: { accessKeyId, secretAccessKey },
  });
  return client;
}

/**
 * Whether the PDF is in the bucket. Without s3:ListBucket, S3 answers 403 for a missing key as
 * well as for bad credentials, so a 403 counts as missing but is logged. Anything else (network
 * trouble, throttling) throws: a passing fault must not look like a deleted scorecard.
 */
export async function scorecardExists(file: string): Promise<boolean> {
  try {
    await getS3Client().send(new HeadObjectCommand({ Bucket: bucket(), Key: file }));
    return true;
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 404) return false;
    if (status === 403) {
      console.warn(
        `Scorecard ${file}: S3 answered 403 (missing, or the SCORECARDS_AWS_* key is wrong)`,
      );
      return false;
    }
    throw err;
  }
}

/** A signed GET URL that displays the PDF in the browser. Signing makes no network call. */
export async function signScorecardUrl(file: string): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: bucket(),
    Key: file,
    ResponseContentType: "application/pdf",
    ResponseContentDisposition: "inline",
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return getSignedUrl(getS3Client() as any, command, { expiresIn: SCORECARD_URL_TTL_SECONDS });
}
