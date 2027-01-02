Pod::Spec.new do |s|
  s.name = 'NymScruple'
  s.version = '1.0.0'
  s.summary = 'Scruple ecash for Nymchat, using a prebuilt library.'
  s.homepage = 'https://nymchat.app'
  s.license = { :type => 'AGPL-3.0', :file => '../../LICENSE' }
  s.author = '21 Million LLC'
  s.source = { :path => '.' }
  s.source_files = 'Classes/**/*.swift'
  s.vendored_frameworks = 'Frameworks/scruple.xcframework'
  s.platform = :ios, '15.5'
  s.swift_version = '5.0'
end
