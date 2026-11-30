# One-off wiring of App.xcodeproj after `npx cap spm-migration-assistant`,
# generalized from the script that moved Gym2 to Swift Package Manager.
# PLUGINS.md lists the migration steps around it.
#
# Run from the game's ios/App directory:
#
#   ruby migrate-ios-spm.rb --firebase <version>:<Product>[,<Product>...] \
#     [--package <repositoryURL>@<version>[:<Product>[,<Product>...]]]...
#
#   ruby ../../node_modules/@barsuk/game-starter/tools/migrate-ios-spm.rb \
#     --firebase 12.19.3:FirebaseCore \
#     --package https://github.com/googleads/googleads-mobile-ios-mediation-meta@6.22.100:MetaAdapterTarget \
#     --package https://github.com/webview-native-ui/engine@1.0.11
#
# Every version is pinned exactly. Firebase products are the ones AppDelegate
# imports; the npm Firebase plugins bring their own through CapApp-SPM.
# A --package without products only pins a package a plugin already links. The
# Engine needs that, at ios.dependencies["@webview-native-ui/engine"] of the
# starter's plugins manifest: the AdMob plugin requires it with an open `from:`
# range, so a fresh resolve takes whatever is newest that day, where CocoaPods
# took it from the npm package.
#
# Needs the Ruby gem `xcodeproj`. CocoaPods bundles it, so a Homebrew CocoaPods
# install already has one, e.g.
#   GEM_PATH=/usr/local/Cellar/cocoapods/1.17.0_1/libexec PATH=/usr/local/opt/ruby/bin:$PATH ruby ...
#
# It wires, in one save:
# - the local CapApp-SPM package, its product linked to target App;
# - each remote package at its exact version, its products (if any) linked to App;
# - ../debug.xcconfig as the base of the project-level Debug configuration;
# - the Crashlytics phase running `run` from SourcePackages instead of Pods;
# - -ObjC in every OTHER_LDFLAGS of App: the mediation adapters are static
#   Objective-C archives that nothing references by name, the Google packages do
#   not pass -ObjC, and the CocoaPods xcconfig that did is gone, so without it
#   the linker drops the adapters and the networks silently stop serving;
# - the project-level IPHONEOS_DEPLOYMENT_TARGET raised to App's: `cap sync ios`
#   writes CapApp-SPM's SwiftPM platform from the first value it finds in
#   project.pbxproj, which is the project-level one.
# Not idempotent: a project that already references CapApp-SPM is refused.
require 'optparse'
require 'xcodeproj'

firebase = nil
packages = []
OptionParser.new do |parser|
  parser.banner = 'Usage: ruby migrate-ios-spm.rb --firebase <version>:<Product>[,...] [--package <url>@<version>[:<Product>[,...]]]...'
  parser.on('--firebase SPEC') do |spec|
    match = spec.match(/\A([^:@]+):(.+)\z/) or abort "--firebase #{spec}: expected <version>:<Product>[,<Product>...]"
    firebase = ['https://github.com/firebase/firebase-ios-sdk', match[1], match[2].split(',')]
  end
  parser.on('--package SPEC') do |spec|
    match = spec.match(/\A(https:\/\/.+)@([^@:]+)(?::(.+))?\z/) or abort "--package #{spec}: expected <repositoryURL>@<version>[:<Product>[,<Product>...]]"
    packages << [match[1], match[2], match[3].to_s.split(',')]
  end
end.parse!
abort '--firebase is required: the Crashlytics phase runs from firebase-ios-sdk' unless firebase
abort 'run from ios/App after `npx cap spm-migration-assistant`: ../debug.xcconfig is missing' unless File.exist?('../debug.xcconfig')

project = Xcodeproj::Project.open('App.xcodeproj')
target = project.targets.find { |t| t.name == 'App' } or abort 'no App target'
root = project.root_object
if root.package_references.any? { |ref| ref.is_a?(Xcodeproj::Project::Object::XCLocalSwiftPackageReference) && ref.relative_path == 'CapApp-SPM' }
  abort 'CapApp-SPM is already a package reference; this project is wired, nothing changed'
end
debug = project.build_configurations.find { |c| c.name == 'Debug' } or abort 'no project-level Debug configuration'
phase = target.shell_script_build_phases.find { |p| p.name == 'Firebase Crashlytics' } or abort 'no Crashlytics phase'
old = '"${PODS_ROOT}/FirebaseCrashlytics/run"'
abort 'unexpected Crashlytics script' unless phase.shell_script.include?(old)
abort 'Crashlytics phase must stay last' unless target.build_phases.last == phase
app_targets = target.build_configurations.map { |c| c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] }.uniq
abort "App configurations disagree on IPHONEOS_DEPLOYMENT_TARGET: #{app_targets.inspect}" unless app_targets.size == 1 && app_targets[0]

def link(project, target, product)
  dep = project.new(Xcodeproj::Project::Object::XCSwiftPackageProductDependency)
  yield dep
  dep.product_name = product
  target.package_product_dependencies << dep
  file = project.new(Xcodeproj::Project::Object::PBXBuildFile)
  file.product_ref = dep
  target.frameworks_build_phase.files << file
end

local = project.new(Xcodeproj::Project::Object::XCLocalSwiftPackageReference)
local.relative_path = 'CapApp-SPM'
root.package_references << local
link(project, target, 'CapApp-SPM') { |dep| dep.package = local }
(packages + [firebase]).each do |url, version, products|
  ref = project.new(Xcodeproj::Project::Object::XCRemoteSwiftPackageReference)
  ref.repositoryURL = url
  ref.requirement = { 'kind' => 'exactVersion', 'version' => version }
  root.package_references << ref
  products.each { |product| link(project, target, product) { |dep| dep.package = ref } }
end

debug.base_configuration_reference = project.main_group.new_reference('../debug.xcconfig')
phase.shell_script = phase.shell_script.sub(old, '"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/run"')

# A conditional variant replaces the plain setting where its condition holds, so
# each one needs the flag; the verifier checks the same.
target.build_configurations.each do |config|
  settings = config.build_settings
  keys = settings.keys.grep(/\AOTHER_LDFLAGS(\[.*\])?\z/)
  keys = ['OTHER_LDFLAGS'] if keys.empty?
  keys.each do |key|
    value = settings[key]
    case value
    when nil then settings[key] = ['$(inherited)', '-ObjC']
    when Array then settings[key] = value + ['-ObjC'] unless value.include?('-ObjC')
    else settings[key] = "#{value} -ObjC" unless value.split(/\s+/).include?('-ObjC')
    end
  end
end

project.build_configurations.each do |config|
  current = config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']
  if current && Gem::Version.new(current) < Gem::Version.new(app_targets[0])
    config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = app_targets[0]
  end
end

project.save
puts 'wired'
