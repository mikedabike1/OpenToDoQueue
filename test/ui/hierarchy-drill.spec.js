import { expect, test } from './helpers/server-fixture.js';

test.describe('Hierarchy left-to-right drill-in and two-stage vertical Work Item expand', () => {
  test('drills left-to-right across Features -> PBIs -> Tasks panels instead of nesting in one view', async ({
    page,
    harness,
  }) => {
    const { appUrl, seeded } = harness;
    await page.goto(appUrl);

    const drillTrack = page.locator('.drill-track');
    const featuresPanel = page.locator('section.drill-panel[aria-label="Features"]');
    const pbisPanel = page.locator('section.drill-panel[aria-label="PBIs"]');
    const tasksPanel = page.locator('section.drill-panel[aria-label="Tasks"]');

    // Level 0 (Features): track starts at 0%, PBIs and Tasks are NOT nested inside Features panel
    await expect(drillTrack).toHaveAttribute('style', /translateX\(-?0%\)/);
    await expect(featuresPanel.locator('.drill-heading')).toHaveText('Features');
    await expect(featuresPanel).toContainText(seeded.feature1.title);
    await expect(featuresPanel).toContainText(seeded.feature2.title);
    await expect(featuresPanel.locator('.key-pbi')).toHaveCount(0);
    await expect(featuresPanel.locator('.key-task')).toHaveCount(0);
    await expect(pbisPanel).toContainText('Select a Feature');
    await expect(tasksPanel).toContainText('Select a PBI');

    // Drill right into Feature 1 -> Level 1 (PBIs)
    await featuresPanel
      .getByRole('button', { name: `View PBIs for ${seeded.feature1.title}` })
      .click();

    await expect(drillTrack).toHaveAttribute('style', /translateX\(-100%\)/);
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('feature') === String(seeded.feature1.id)
    );
    await expect(pbisPanel.locator('.drill-heading')).toHaveText(seeded.feature1.title);
    await expect(pbisPanel).toContainText(seeded.pbi1.title);
    await expect(pbisPanel).toContainText(seeded.pbi2.title);
    await expect(pbisPanel.locator('.key-task')).toHaveCount(0);

    // Drill right into PBI 1 -> Level 2 (Tasks)
    await pbisPanel.getByRole('button', { name: `View tasks for ${seeded.pbi1.title}` }).click();

    await expect(drillTrack).toHaveAttribute('style', /translateX\(-200%\)/);
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('feature') === String(seeded.feature1.id) &&
        url.searchParams.get('pbi') === String(seeded.pbi1.id)
    );
    await expect(tasksPanel.locator('.drill-heading')).toHaveText(seeded.pbi1.title);
    await expect(tasksPanel).toContainText(seeded.task1.title);
    await expect(tasksPanel).toContainText(seeded.task2.title);

    // Drill back left via rail and keyboard/rail
    await tasksPanel.getByRole('button', { name: 'Back to PBIs' }).click();
    await expect(drillTrack).toHaveAttribute('style', /translateX\(-100%\)/);

    await pbisPanel.getByRole('button', { name: 'Back to Features' }).click();
    await expect(drillTrack).toHaveAttribute('style', /translateX\(-?0%\)/);
  });

  test('clicking a Work Item vertically expands its editable description first, supporting Revert and Save', async ({
    page,
    harness,
  }) => {
    const { appUrl, adapter, seeded } = harness;
    await page.goto(appUrl);

    const drillTrack = page.locator('.drill-track');
    const featureTile = page.locator(
      `article.drill-tile[data-drag-kind="feature"][data-drag-id="${seeded.feature1.id}"]`
    );

    await expect(featureTile).not.toHaveClass(/\bexpanded\b/);
    await expect(featureTile.locator('.tile-body')).toHaveAttribute('aria-expanded', 'false');
    await expect(featureTile.locator('.tile-description')).toHaveText(
      'Deliver SSO and token lifecycle management.'
    );

    // Click tile header -> vertical Stage 1 summary expand (no horizontal drill)
    await featureTile.locator('.tile-title-row').click();

    await expect(drillTrack).toHaveAttribute('style', /translateX\(-?0%\)/);
    await expect(featureTile).toHaveClass(/\bexpanded\b/);
    await expect(featureTile.locator('.tile-body')).toHaveAttribute('aria-expanded', 'true');
    await expect(featureTile.locator('.tile-description')).toHaveCount(0);

    // Stage 1 shows editable description + "More" button, NOT Stage 2 full fields yet
    await expect(featureTile.locator('.tile-summary')).toBeVisible();
    await expect(featureTile.locator('.tile-detail')).toHaveCount(0);

    const summaryTextarea = featureTile.locator('.tile-summary-textarea');
    await expect(summaryTextarea).toHaveValue(seeded.feature1.description);
    await expect(
      featureTile.getByRole('button', { name: 'Show more details and fields' })
    ).toContainText('More');
    await expect(featureTile.locator('.tile-summary-actions')).toHaveCount(0);

    // Typing reveals dirty actions; Revert restores original description
    await summaryTextarea.fill('Temporary draft to revert.');
    await expect(featureTile.locator('.tile-summary-actions')).toContainText('Unsaved changes');
    await featureTile
      .locator('.tile-summary-actions')
      .getByRole('button', { name: 'Revert' })
      .click();
    await expect(summaryTextarea).toHaveValue(seeded.feature1.description);
    await expect(featureTile.locator('.tile-summary-actions')).toHaveCount(0);

    // Saving updates the Source of Truth and collapsed preview sentence
    const updatedDescription = 'Refined SSO architecture summary. Additional implementation notes.';
    await summaryTextarea.fill(updatedDescription);
    await featureTile
      .locator('.tile-summary-actions')
      .getByRole('button', { name: 'Save' })
      .click();
    await expect(featureTile.locator('.tile-summary-actions')).toHaveCount(0);

    await featureTile.locator('.tile-title-row').click();
    await expect(featureTile).not.toHaveClass(/\bexpanded\b/);
    await expect(featureTile.locator('.tile-description')).toHaveText(
      'Refined SSO architecture summary.'
    );

    const storedFeature = await adapter.getItem('feature', seeded.feature1.id);
    expect(storedFeature.description).toBe(updatedDescription);
  });

  test('clicking "More" extends Stage 1 into Stage 2 with draft handoff and all editable fields across Feature, PBI, and Task', async ({
    page,
    harness,
  }) => {
    const { appUrl, seeded } = harness;
    await page.goto(appUrl);

    const featuresPanel = page.locator('section.drill-panel[aria-label="Features"]');
    const pbisPanel = page.locator('section.drill-panel[aria-label="PBIs"]');
    const tasksPanel = page.locator('section.drill-panel[aria-label="Tasks"]');

    // 1. Feature Stage 2 fields (including target_date)
    const featureTile = featuresPanel.locator(
      `article.drill-tile[data-drag-kind="feature"][data-drag-id="${seeded.feature1.id}"]`
    );
    await featureTile.locator('.tile-title-row').click();
    await featureTile.getByRole('button', { name: 'Show more details and fields' }).click();

    await expect(featureTile.locator('.tile-summary')).toHaveCount(0);
    const featureDetail = featureTile.locator('.tile-detail');
    await expect(featureDetail).toBeVisible();
    await expect(featureDetail.locator('input[name="target_date"]')).toHaveValue('2027-02-15');
    await featureDetail.getByRole('button', { name: 'Cancel' }).click();
    await expect(featureTile).not.toHaveClass(/\bexpanded\b/);

    // 2. Drill to PBI, edit unsaved Stage 1 description, click "More", verify draft handoff + all PBI fields
    await featuresPanel
      .getByRole('button', { name: `View PBIs for ${seeded.feature1.title}` })
      .click();

    const pbiTile = pbisPanel.locator(
      `article.drill-tile[data-drag-kind="pbi"][data-drag-id="${seeded.pbi1.id}"]`
    );
    await pbiTile.locator('.tile-title-row').click();
    await pbiTile.locator('.tile-summary-textarea').fill('Draft carried into full editor.');
    await pbiTile.getByRole('button', { name: 'Show more details and fields' }).click();

    const pbiDetail = pbiTile.locator('.tile-detail');
    await expect(pbiDetail).toBeVisible();
    await expect(pbiDetail.locator('input[name="title"]')).toHaveValue(seeded.pbi1.title);
    await expect(pbiDetail.locator('textarea[name="description"]')).toHaveValue(
      'Draft carried into full editor.'
    );
    await expect(pbiDetail.locator('select[name="status"]')).toHaveValue('in_progress');
    await expect(pbiDetail.locator('select[name="priority"]')).toHaveValue('high');
    await expect(pbiDetail.locator('input[name="assignee"]')).toHaveValue('Jordan');
    await expect(pbiDetail.locator('input[name="team"]')).toHaveValue('Identity');
    await expect(pbiDetail.locator('input[name="iteration"]')).toHaveValue('Sprint 1');
    await expect(pbiDetail.locator('input[name="labels"]')).toHaveValue('oauth');
    await expect(pbiDetail.locator('select[name="feature_id"]')).toHaveValue(
      String(seeded.feature1.id)
    );
    await expect(pbiDetail.locator('input[name="story_points"]')).toHaveValue('5');
    await expect(pbiDetail.locator('textarea[name="acceptance_criteria"]')).toHaveValue(
      seeded.pbi1.acceptance_criteria
    );

    // Edit and save full PBI fields
    await pbiDetail.locator('input[name="title"]').fill('Hardened OAuth callback flow');
    await pbiDetail.locator('select[name="priority"]').selectOption('critical');
    await pbiDetail.locator('input[name="assignee"]').fill('Casey');
    await pbiDetail.locator('input[name="team"]').fill('Security');
    await pbiDetail.locator('input[name="iteration"]').fill('Sprint 3');
    await pbiDetail.locator('input[name="labels"]').fill('oauth, pkce');
    await pbiDetail.locator('input[name="story_points"]').fill('8');
    await pbiDetail
      .locator('textarea[name="acceptance_criteria"]')
      .fill('- Enforce PKCE S256\n- Rotate refresh token');
    await pbiDetail.getByRole('button', { name: 'Save' }).click();

    await expect(pbiTile).not.toHaveClass(/\bexpanded\b/);
    await expect(pbiTile).toContainText('Hardened OAuth callback flow');
    await expect(pbiTile).toContainText('Casey');
    await expect(pbiTile).toContainText('Sprint 3');
    await expect(pbiTile).toContainText('8 pt');
    await expect(pbiTile.locator('.tile-description')).toHaveText(
      'Draft carried into full editor.'
    );

    // Reload and verify persisted fields in Stage 2
    await page.reload();
    await pbiTile.locator('.tile-title-row').click();
    await pbiTile.getByRole('button', { name: 'Show more details and fields' }).click();
    await expect(pbiTile.locator('input[name="team"]')).toHaveValue('Security');
    await expect(pbiTile.locator('input[name="labels"]')).toHaveValue('oauth, pkce');
    await expect(pbiTile.locator('textarea[name="acceptance_criteria"]')).toHaveValue(
      '- Enforce PKCE S256\n- Rotate refresh token'
    );
    await pbiTile.locator('.tile-detail').getByRole('button', { name: 'Cancel' }).click();

    // 3. Drill to Task and verify Stage 1 -> "More" Stage 2 Task fields (pbi_id + estimate_hours)
    await pbisPanel
      .getByRole('button', { name: 'View tasks for Hardened OAuth callback flow' })
      .click();

    const taskTile = tasksPanel.locator(
      `article.drill-tile[data-drag-kind="task"][data-drag-id="${seeded.task1.id}"]`
    );
    await taskTile.locator('.tile-title-row').click();
    await expect(taskTile.locator('.tile-summary')).toBeVisible();
    await taskTile.getByRole('button', { name: 'Show more details and fields' }).click();

    const taskDetail = taskTile.locator('.tile-detail');
    await expect(taskDetail.locator('select[name="pbi_id"]')).toHaveValue(String(seeded.pbi1.id));
    await expect(taskDetail.locator('input[name="estimate_hours"]')).toHaveValue('3');

    await taskDetail.locator('input[name="estimate_hours"]').fill('4.5');
    await taskDetail.getByRole('button', { name: 'Save' }).click();
    await expect(taskTile).not.toHaveClass(/\bexpanded\b/);
    await expect(taskTile).toContainText('4.5h');
  });
});
