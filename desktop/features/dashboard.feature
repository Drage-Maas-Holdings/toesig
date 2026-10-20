Feature: Dashboard
  The dashboard lists the monitors on the left and shows the selected monitor on the
  right. It reads from the local Worker, which checks the test sites, and it refreshes
  every 30 seconds.

  Background:
    Given a working connection is saved
    And the Worker has no monitors
    And the test sites are working

  Scenario: Monitors show in the list
    Given the Worker has the monitors "Church site" and "Giving"
    And the Worker has run its checks 3 times
    And the app has just started
    Then the list shows "Church site, Giving"
    And "Church site" has a "100%" badge that is green
    And the last 3 heartbeats of "Church site" are green
    And the heartbeats of "Church site" before the last 3 are grey

  Scenario: Searching the list
    Given the Worker has the monitors "Church site" and "Giving"
    And the app has just started
    When I search for "CHURCH"
    Then the list shows "Church site"
    When I search for "site/giving"
    Then the list shows "Giving"
    When I search for "nothing like this"
    Then the list shows no monitors
    When I clear the search
    Then the list shows "Church site, Giving"

  Scenario: Selecting a monitor shows its details
    Given the Worker has the monitors "Church site" and "Giving"
    And the Worker has run its checks 3 times
    And the app has just started
    When I select "Church site"
    Then the details show the name "Church site" and the URL "http://127.0.0.1:8789/site/church-site"
    And the details have the buttons "Pause, Edit, Delete"
    And the details show the status "Up"
    And the details say "Check every 60 seconds."
    And the details show the figures "Response, Avg. Response, Uptime, Uptime" and no certificate
    And the figure "Uptime (24-hour)" is "100%"
    And the figure "Uptime (30-day)" is "100%"
    And the response-time chart is drawn

  Scenario: A failed check shows as a red heartbeat
    Given the Worker has the monitors "Church site" and "Giving"
    And the test site for "Giving" is failing
    And the Worker has run its checks 2 times
    And the app has just started
    Then the last heartbeat of "Giving" is red
    And "Giving" has a "0%" badge that is red
    And the last heartbeat of "Church site" is green

  Scenario: A monitor with no checks yet is grey
    Given the Worker has the monitors "Church site" and "Giving"
    And the app has just started
    Then "Giving" has a "No data" badge that is grey
    And the heartbeats of "Giving" are all grey

  Scenario: The dashboard says when there are no monitors
    Given the app has just started
    Then the dashboard says there are no monitors yet and points to "Add New Monitor"

  Scenario: The dashboard refreshes on its own
    Given the Worker has the monitors "Church site" and "Giving"
    And the Worker has run its checks 2 times
    And the app has just started
    When I select "Giving"
    Then the last heartbeat of "Giving" is green
    When the test site for "Giving" is failing
    And the Worker has run its checks 2 times
    Then within 40 seconds the last heartbeat of "Giving" is red
    And the details show the status "Down"
