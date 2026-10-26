Feature: App shell
  The header shows the logo and the name Toesig on the left, and the Status Page,
  Dashboard and Settings buttons on the right. Status Page is disabled until a later
  issue turns it into the SSH section.

  Background:
    Given a working connection is saved
    And the app has just started

  Scenario: Status Page is disabled
    Then the header shows the logo "Toesig" and the buttons "Status Page, Dashboard, Settings"
    And the "Status Page" button is disabled
    When I click the "Status Page" button
    Then the Dashboard screen is open
